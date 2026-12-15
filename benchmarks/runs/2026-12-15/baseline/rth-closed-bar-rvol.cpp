#include "sierrachart.h"

#include <algorithm>
#include <utility>
#include <vector>

SCDLLName("Bench_RthRvol")

struct RthDayVolumeProfile
{
    int TradingDay = 0;
    std::vector<std::pair<int, double>> TimeToCumVol;
};

static double LookupCumVolAtTime(const RthDayVolumeProfile& Profile, int TimeSec)
{
    if (Profile.TimeToCumVol.empty())
        return 0.0;

    auto It = std::upper_bound(
        Profile.TimeToCumVol.begin(),
        Profile.TimeToCumVol.end(),
        TimeSec,
        [](int TargetTime, const std::pair<int, double>& Entry)
        {
            return TargetTime < Entry.first;
        }
    );

    if (It == Profile.TimeToCumVol.begin())
        return 0.0;

    --It;
    return It->second;
}

SCSFExport scsf_BenchRthRvol(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Rvol = sc.Subgraph[0];
    SCSubgraphRef Subgraph_Baseline = sc.Subgraph[1];

    SCInputRef Input_LookbackDays = sc.Input[0];
    SCInputRef Input_RthStart = sc.Input[1];
    SCInputRef Input_RthEnd = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench RTH Closed-Bar RVOL";
        sc.AutoLoop = 0;
        sc.GraphRegion = 1;

        Subgraph_Rvol.Name = "RVOL %";
        Subgraph_Rvol.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Rvol.PrimaryColor = RGB(70, 210, 255);
        Subgraph_Rvol.LineWidth = 2;

        Subgraph_Baseline.Name = "100% Baseline";
        Subgraph_Baseline.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_Baseline.PrimaryColor = RGB(150, 150, 150);
        Subgraph_Baseline.LineWidth = 1;

        Input_LookbackDays.Name = "Lookback Trading Days";
        Input_LookbackDays.SetInt(20);
        Input_LookbackDays.SetIntLimits(1, 250);

        Input_RthStart.Name = "RTH Start Time";
        Input_RthStart.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_RthEnd.Name = "RTH End Time";
        Input_RthEnd.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int LookbackDays = (std::max)(1, Input_LookbackDays.GetInt());
    const int RthStartSec = Input_RthStart.GetTime();
    const int RthEndSec = Input_RthEnd.GetTime();
    const int LastBarIndex = sc.ArraySize - 1;

    std::vector<RthDayVolumeProfile> CompletedDays;
    CompletedDays.reserve(64);

    RthDayVolumeProfile ActiveDay;
    bool HasActiveDay = false;
    double ActiveCumVol = 0.0;
    double LastClosedRvol = 0.0;
    bool HasLastClosedRvolToday = false;

    for (int i = 0; i < sc.ArraySize; ++i)
    {
        Subgraph_Baseline[i] = 100.0f;

        const int TradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[i]);
        const int BarTimeSec = sc.BaseDateTimeIn[i].GetTime();

        if (!HasActiveDay)
        {
            ActiveDay.TradingDay = TradingDay;
            ActiveDay.TimeToCumVol.clear();
            HasActiveDay = true;
            ActiveCumVol = 0.0;
            HasLastClosedRvolToday = false;
        }
        else if (TradingDay != ActiveDay.TradingDay)
        {
            if (!ActiveDay.TimeToCumVol.empty())
                CompletedDays.push_back(std::move(ActiveDay));

            ActiveDay = RthDayVolumeProfile();
            ActiveDay.TradingDay = TradingDay;
            ActiveCumVol = 0.0;
            HasLastClosedRvolToday = false;
        }

        const bool IsInRth = (BarTimeSec >= RthStartSec && BarTimeSec <= RthEndSec);
        if (!IsInRth)
        {
            Subgraph_Rvol[i] = 0.0f;
            continue;
        }

        // Exclude the currently forming bar (sc.ArraySize - 1) to prevent bar-open sawtooth drops.
        if (i == LastBarIndex)
        {
            Subgraph_Rvol[i] = HasLastClosedRvolToday ? static_cast<float>(LastClosedRvol) : 0.0f;
            continue;
        }

        ActiveCumVol += (std::max)(0.0, static_cast<double>(sc.Volume[i]));
        ActiveDay.TimeToCumVol.emplace_back(BarTimeSec, ActiveCumVol);

        const int TotalCompleted = static_cast<int>(CompletedDays.size());
        const int DaysToAverage = (std::min)(LookbackDays, TotalCompleted);
        if (DaysToAverage <= 0)
        {
            Subgraph_Rvol[i] = 0.0f;
            continue;
        }

        double SumHistCum = 0.0;
        int ValidDays = 0;
        for (int d = TotalCompleted - DaysToAverage; d < TotalCompleted; ++d)
        {
            const double HistCum = LookupCumVolAtTime(CompletedDays[static_cast<size_t>(d)], BarTimeSec);
            if (HistCum > 0.0)
            {
                SumHistCum += HistCum;
                ++ValidDays;
            }
        }

        if (ValidDays > 0 && SumHistCum > 0.0)
        {
            const double AvgCum = SumHistCum / static_cast<double>(ValidDays);
            const double RvolPct = (std::max)(0.0, 100.0 * ActiveCumVol / AvgCum);
            Subgraph_Rvol[i] = static_cast<float>(RvolPct);
            LastClosedRvol = RvolPct;
            HasLastClosedRvolToday = true;
        }
        else
        {
            Subgraph_Rvol[i] = 0.0f;
        }
    }
}
