#include "sierrachart.h"
#include <algorithm>
#include <map>
#include <vector>

SCDLLName("Bench_RthRvol")

SCSFExport scsf_BenchRthRvol(SCStudyInterfaceRef sc)
{
	SCSubgraphRef Subgraph_RvolPct = sc.Subgraph[0];
	SCSubgraphRef Subgraph_Baseline = sc.Subgraph[1];

	SCInputRef Input_LookbackDays = sc.Input[0];
	SCInputRef Input_RthStartTime = sc.Input[1];
	SCInputRef Input_RthEndTime = sc.Input[2];

	if (sc.SetDefaults)
	{
		sc.GraphName = "RTH Closed-Bar RVOL";
		sc.StudyDescription = "Replay-safe cumulative RTH relative volume (%) using closed bars only.";
		sc.GraphRegion = 1;
		sc.AutoLoop = 0;

		Subgraph_RvolPct.Name = "RVOL %";
		Subgraph_RvolPct.DrawStyle = DRAWSTYLE_LINE;
		Subgraph_RvolPct.PrimaryColor = RGB(70, 200, 255);
		Subgraph_RvolPct.LineWidth = 2;
		Subgraph_RvolPct.DrawZeros = false;

		Subgraph_Baseline.Name = "100% Baseline";
		Subgraph_Baseline.DrawStyle = DRAWSTYLE_DASH;
		Subgraph_Baseline.PrimaryColor = RGB(140, 140, 150);
		Subgraph_Baseline.LineWidth = 1;
		Subgraph_Baseline.DrawZeros = true;

		Input_LookbackDays.Name = "Lookback Completed Trading Days";
		Input_LookbackDays.SetInt(20);
		Input_LookbackDays.SetIntLimits(1, 250);

		Input_RthStartTime.Name = "RTH Start Time";
		Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

		Input_RthEndTime.Name = "RTH End Time";
		Input_RthEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

		return;
	}

	if (sc.ArraySize <= 1)
		return;

	const int LookbackDays = (std::max)(1, Input_LookbackDays.GetInt());
	const int RthStartSec = Input_RthStartTime.GetTime();
	const int RthEndSec = Input_RthEndTime.GetTime();

	// Collect cumulative RTH volume curves per trading day using closed bars only (exclude ArraySize - 1).
	struct s_TimeCumPoint
	{
		int TimeSec = 0;
		double CumVol = 0.0;
	};

	const int LastBarIdx = sc.ArraySize - 1;
	const int LastClosedBarIdx = LastBarIdx - 1;

	std::vector<int> DayOrder;
	std::map<int, std::vector<s_TimeCumPoint>> DayCurves;

	// Track per-bar closed cumulative volume and trading day for plotting.
	std::vector<int> BarDay(static_cast<size_t>(sc.ArraySize), 0);
	std::vector<int> BarTimeSec(static_cast<size_t>(sc.ArraySize), 0);
	std::vector<bool> BarInRth(static_cast<size_t>(sc.ArraySize), false);
	std::vector<double> BarCumVol(static_cast<size_t>(sc.ArraySize), 0.0);

	int ActiveDay = -1;
	double RunningCumVol = 0.0;

	for (int i = 0; i <= LastClosedBarIdx; ++i)
	{
		const int Day = sc.GetTradingDayDate(sc.BaseDateTimeIn[i]);
		const int TimeSec = sc.BaseDateTimeIn[i].GetTimeInSeconds();
		const bool InRth = (TimeSec >= RthStartSec && TimeSec <= RthEndSec);

		BarDay[static_cast<size_t>(i)] = Day;
		BarTimeSec[static_cast<size_t>(i)] = TimeSec;
		BarInRth[static_cast<size_t>(i)] = InRth;

		if (Day != ActiveDay)
		{
			ActiveDay = Day;
			RunningCumVol = 0.0;
		}

		if (InRth)
		{
			RunningCumVol += (std::max)(0.0, static_cast<double>(sc.Volume[i]));
			BarCumVol[static_cast<size_t>(i)] = RunningCumVol;

			auto& Curve = DayCurves[Day];
			if (Curve.empty())
				DayOrder.push_back(Day);

			if (!Curve.empty() && Curve.back().TimeSec == TimeSec)
				Curve.back().CumVol = RunningCumVol;
			else
				Curve.push_back({ TimeSec, RunningCumVol });
		}
	}

	auto LookupCumAtOrBefore = [](const std::vector<s_TimeCumPoint>& Curve, int TargetSec) -> double
	{
		if (Curve.empty() || TargetSec < Curve.front().TimeSec)
			return 0.0;

		auto It = std::upper_bound(
			Curve.begin(),
			Curve.end(),
			TargetSec,
			[](int T, const s_TimeCumPoint& Pt) { return T < Pt.TimeSec; });

		if (It == Curve.begin())
			return 0.0;
		--It;
		return It->CumVol;
	};

	// Map each day to its index in DayOrder for fast lookback of prior completed days.
	std::map<int, int> DayPosMap;
	for (size_t idx = 0; idx < DayOrder.size(); ++idx)
		DayPosMap[DayOrder[idx]] = static_cast<int>(idx);

	for (int i = 0; i <= LastClosedBarIdx; ++i)
	{
		Subgraph_Baseline[i] = 100.0;
		Subgraph_RvolPct[i] = 0.0;

		if (!BarInRth[static_cast<size_t>(i)])
			continue;

		const int Day = BarDay[static_cast<size_t>(i)];
		const auto PosIt = DayPosMap.find(Day);
		if (PosIt == DayPosMap.end())
			continue;

		const int CurrentDayPos = PosIt->second;
		const int FirstPriorPos = (std::max)(0, CurrentDayPos - LookbackDays);
		const int PriorCount = CurrentDayPos - FirstPriorPos;
		if (PriorCount <= 0)
			continue;

		const int TimeSec = BarTimeSec[static_cast<size_t>(i)];
		double HistSum = 0.0;
		int ValidDays = 0;

		for (int p = FirstPriorPos; p < CurrentDayPos; ++p)
		{
			const auto CurveIt = DayCurves.find(DayOrder[static_cast<size_t>(p)]);
			if (CurveIt == DayCurves.end())
				continue;

			const double HistCum = LookupCumAtOrBefore(CurveIt->second, TimeSec);
			if (HistCum > 0.0)
			{
				HistSum += HistCum;
				++ValidDays;
			}
		}

		if (ValidDays > 0)
		{
			const double AvgCum = HistSum / static_cast<double>(ValidDays);
			if (AvgCum > 0.0)
			{
				const double TodayCum = BarCumVol[static_cast<size_t>(i)];
				const double RvolPct = (std::min)(10000.0, (std::max)(0.0, 100.0 * TodayCum / AvgCum));
				Subgraph_RvolPct[i] = static_cast<t_ChartArrayDataType>(RvolPct);
			}
		}
	}

	// Live forming bar (LastBarIdx): exclude its partial volume to avoid bar-open sawtooth;
	// carry forward the latest closed-bar RVOL for the same trading day.
	Subgraph_Baseline[LastBarIdx] = 100.0;
	const int LiveDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[LastBarIdx]);
	const int LiveTimeSec = sc.BaseDateTimeIn[LastBarIdx].GetTimeInSeconds();
	const bool LiveInRth = (LiveTimeSec >= RthStartSec && LiveTimeSec <= RthEndSec);

	if (LiveInRth && BarDay[static_cast<size_t>(LastClosedBarIdx)] == LiveDay && BarInRth[static_cast<size_t>(LastClosedBarIdx)])
	{
		Subgraph_RvolPct[LastBarIdx] = Subgraph_RvolPct[LastClosedBarIdx];
	}
	else
	{
		Subgraph_RvolPct[LastBarIdx] = 0.0;
	}
}
