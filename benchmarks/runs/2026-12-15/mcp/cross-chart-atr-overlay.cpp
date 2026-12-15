#include "sierrachart.h"
#include <algorithm>
#include <cmath>
#include <vector>

SCDLLName("Bench_CrossChartAtr")

SCSFExport scsf_BenchCrossChartAtr(SCStudyInterfaceRef sc)
{
	SCSubgraphRef Subgraph_Atr = sc.Subgraph[0];

	SCInputRef Input_SourceChartNumber = sc.Input[0];
	SCInputRef Input_AtrLength = sc.Input[1];

	if (sc.SetDefaults)
	{
		sc.GraphName = "Cross-Chart Wilder ATR";
		sc.StudyDescription = "Replay-safe Wilder ATR computed from another chart and overlaid cleanly.";
		sc.GraphRegion = 1;
		sc.AutoLoop = 0;

		Subgraph_Atr.Name = "Source Wilder ATR";
		Subgraph_Atr.DrawStyle = DRAWSTYLE_LINE;
		Subgraph_Atr.PrimaryColor = RGB(255, 165, 50);
		Subgraph_Atr.LineWidth = 2;
		Subgraph_Atr.DrawZeros = false;

		Input_SourceChartNumber.Name = "Source Chart Number (0 = Disabled)";
		Input_SourceChartNumber.SetChartNumber(0);

		Input_AtrLength.Name = "ATR Length";
		Input_AtrLength.SetInt(14);
		Input_AtrLength.SetIntLimits(1, 500);

		return;
	}

	if (sc.ArraySize <= 0)
		return;

	const int SourceChartNumber = Input_SourceChartNumber.GetChartNumber();
	if (SourceChartNumber <= 0)
	{
		for (int i = sc.UpdateStartIndex; i < sc.ArraySize; ++i)
			Subgraph_Atr[i] = 0.0;
		return;
	}

	const int AtrLength = (std::max)(1, Input_AtrLength.GetInt());

	SCGraphData SourceBaseData;
	SCDateTimeArray SourceDateTimes;
	sc.GetChartBaseData(SourceChartNumber, SourceBaseData);
	sc.GetChartDateTimeArray(SourceChartNumber, SourceDateTimes);

	const int SourceSize = SourceDateTimes.GetArraySize();
	if (SourceSize <= 0 || SourceBaseData[SC_HIGH].GetArraySize() < SourceSize
		|| SourceBaseData[SC_LOW].GetArraySize() < SourceSize
		|| SourceBaseData[SC_LAST].GetArraySize() < SourceSize)
	{
		return;
	}

	// Clamp rightmost allowed source bar to sc.GetCurrentDateTime() so single-chart replay never leaks future bars.
	const SCDateTime CurrentReplayOrLiveTime = sc.GetCurrentDateTime();
	int MaxValidSourceIndex = -1;
	{
		int Lo = 0;
		int Hi = SourceSize - 1;
		while (Lo <= Hi)
		{
			const int Mid = Lo + ((Hi - Lo) / 2);
			if (SourceDateTimes[Mid] <= CurrentReplayOrLiveTime)
			{
				MaxValidSourceIndex = Mid;
				Lo = Mid + 1;
			}
			else
			{
				Hi = Mid - 1;
			}
		}
	}

	if (MaxValidSourceIndex < 0)
		return;

	// Compute Wilder's ATR in double precision up to MaxValidSourceIndex.
	std::vector<double> SourceAtr(static_cast<size_t>(MaxValidSourceIndex + 1), 0.0);
	double TrSum = 0.0;
	double PrevAtr = 0.0;

	for (int s = 0; s <= MaxValidSourceIndex; ++s)
	{
		const double HighVal = static_cast<double>(SourceBaseData[SC_HIGH][s]);
		const double LowVal = static_cast<double>(SourceBaseData[SC_LOW][s]);
		double TrueRange = HighVal - LowVal;

		if (s > 0)
		{
			const double PrevClose = static_cast<double>(SourceBaseData[SC_LAST][s - 1]);
			const double HighPrevClose = std::fabs(HighVal - PrevClose);
			const double LowPrevClose = std::fabs(LowVal - PrevClose);
			TrueRange = (std::max)(TrueRange, (std::max)(HighPrevClose, LowPrevClose));
		}

		if (s < AtrLength)
		{
			TrSum += TrueRange;
			if (s == AtrLength - 1)
			{
				PrevAtr = TrSum / static_cast<double>(AtrLength);
				SourceAtr[static_cast<size_t>(s)] = PrevAtr;
			}
		}
		else
		{
			PrevAtr = ((PrevAtr * static_cast<double>(AtrLength - 1)) + TrueRange) / static_cast<double>(AtrLength);
			SourceAtr[static_cast<size_t>(s)] = PrevAtr;
		}
	}

	// Map source ATR onto destination chart bars without lookahead.
	int SrcCursor = 0;
	for (int i = 0; i < sc.ArraySize; ++i)
	{
		const SCDateTime DestTime = sc.BaseDateTimeIn[i];
		const SCDateTime EffectiveTime = (DestTime <= CurrentReplayOrLiveTime) ? DestTime : CurrentReplayOrLiveTime;

		while (SrcCursor < MaxValidSourceIndex && SourceDateTimes[SrcCursor + 1] <= EffectiveTime)
			++SrcCursor;

		if (SourceDateTimes[SrcCursor] <= EffectiveTime)
			Subgraph_Atr[i] = static_cast<t_ChartArrayDataType>(SourceAtr[static_cast<size_t>(SrcCursor)]);
		else
			Subgraph_Atr[i] = 0.0;
	}
}
