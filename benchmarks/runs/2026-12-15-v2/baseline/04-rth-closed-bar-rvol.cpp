#include "sierrachart.h"
#include <deque>
#include <map>

SCDLLName("Bench04_RthRvol")

namespace
{
struct s_RthSessionCumVol
{
    int TradingDay = 0;
    std::map<int, double> CumVolBySec;
};

bool IsWithinRth(int barSec, int startSec, int endSec)
{
    if (startSec <= endSec)
        return (barSec >= startSec && barSec <= endSec);
    return (barSec >= startSec || barSec <= endSec);
}

double ComputeHistoricalAvgCumVol(const std::deque<s_RthSessionCumVol>& history, int bucketSec)
{
    double sumCumVol = 0.0;
    int validSessions = 0;

    for (size_t s = 0; s < history.size(); ++s)
    {
        const std::map<int, double>& cumMap = history[s].CumVolBySec;
        if (cumMap.empty())
            continue;

        std::map<int, double>::const_iterator it = cumMap.upper_bound(bucketSec);
        if (it == cumMap.begin())
            continue;

        --it;
        sumCumVol += it->second;
        ++validSessions;
    }

    if (validSessions <= 0)
        return 0.0;

    return sumCumVol / static_cast<double>(validSessions);
}
} // namespace

SCSFExport scsf_Bench04RthRvol(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_RvolPct = sc.Subgraph[0];
    SCSubgraphRef Subgraph_Ref100 = sc.Subgraph[1];

    SCInputRef Input_LookbackSessions = sc.Input[0];
    SCInputRef Input_RthStartTime = sc.Input[1];
    SCInputRef Input_RthEndTime = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "RTH Closed-Bar RVOL (%)";
        sc.StudyDescription = "Replay-safe cumulative RTH relative volume excluding the live forming bar to prevent bar-open sawtooth drops.";
        sc.GraphRegion = 1;
        sc.AutoLoop = 0;

        Subgraph_RvolPct.Name = "RVOL %";
        Subgraph_RvolPct.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_RvolPct.PrimaryColor = RGB(0, 200, 255);
        Subgraph_RvolPct.LineWidth = 2;
        Subgraph_RvolPct.DrawZeros = false;

        Subgraph_Ref100.Name = "100% Reference";
        Subgraph_Ref100.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_Ref100.PrimaryColor = RGB(140, 140, 140);
        Subgraph_Ref100.LineWidth = 1;
        Subgraph_Ref100.DrawZeros = true;

        Input_LookbackSessions.Name = "Lookback Completed Sessions";
        Input_LookbackSessions.SetInt(20);
        Input_LookbackSessions.SetIntLimits(1, 250);

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(HMSToTime(9, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(HMSToTime(16, 0, 0));

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    int& pLastArraySize = sc.GetPersistentInt(0);
    double& pLastLiveRvol = sc.GetPersistentDouble(0);
    int& pLastLiveIsRth = sc.GetPersistentInt(1);

    const int lastIdx = sc.ArraySize - 1;

    // Fast path for intrabar ticks on the currently forming bar:
    // the forming bar is excluded from live cumulative RVOL, so its plotted value stays flat until bar close.
    if (!sc.IsFullRecalculation && sc.UpdateStartIndex == lastIdx && sc.ArraySize == pLastArraySize)
    {
        Subgraph_Ref100[lastIdx] = 100.0f;
        Subgraph_RvolPct[lastIdx] = pLastLiveIsRth ? static_cast<float>(pLastLiveRvol) : 0.0f;
        return;
    }

    const int lookbackSessions = Input_LookbackSessions.GetInt();
    const int rthStartSec = Input_RthStartTime.GetTime();
    const int rthEndSec = Input_RthEndTime.GetTime();

    std::deque<s_RthSessionCumVol> completedSessions;
    s_RthSessionCumVol activeSession;
    bool hasActiveSession = false;
    double activeCumVol = 0.0;
    int lastClosedRthSec = -1;

    for (int i = 0; i < sc.ArraySize; ++i)
    {
        Subgraph_Ref100[i] = 100.0f;
        Subgraph_RvolPct[i] = 0.0f;

        const SCDateTime barDt = sc.BaseDateTimeIn[i];
        const int tradingDay = sc.GetTradingDayDate(barDt);
        const int barSec = barDt.GetTimeInSeconds();
        const bool isFormingBar = (i == lastIdx);

        // Roll over to a new CME trading day
        if (!hasActiveSession || tradingDay != activeSession.TradingDay)
        {
            if (hasActiveSession && !activeSession.CumVolBySec.empty())
            {
                completedSessions.push_back(activeSession);
                while (static_cast<int>(completedSessions.size()) > lookbackSessions)
                    completedSessions.pop_front();
            }

            activeSession.TradingDay = tradingDay;
            activeSession.CumVolBySec.clear();
            hasActiveSession = true;
            activeCumVol = 0.0;
            lastClosedRthSec = -1;
        }

        if (!IsWithinRth(barSec, rthStartSec, rthEndSec))
            continue;

        if (!isFormingBar)
        {
            // Closed bar: accumulate RTH volume in double precision and compare against prior N completed sessions
            activeCumVol += static_cast<double>(sc.Volume[i]);
            activeSession.CumVolBySec[barSec] = activeCumVol;
            lastClosedRthSec = barSec;

            const double avgCumVol = ComputeHistoricalAvgCumVol(completedSessions, barSec);
            if (avgCumVol > 0.0)
            {
                const double rvolPct = 100.0 * activeCumVol / avgCumVol;
                Subgraph_RvolPct[i] = static_cast<float>(rvolPct);
            }
        }
        else
        {
            // Currently forming bar: exclude its partial volume to prevent bar-open sawtooth drop.
            // Compare closed-bar cumulative volume today against historical average at the last closed RTH bucket.
            if (lastClosedRthSec >= 0)
            {
                const double avgCumVol = ComputeHistoricalAvgCumVol(completedSessions, lastClosedRthSec);
                if (avgCumVol > 0.0)
                {
                    const double rvolPct = 100.0 * activeCumVol / avgCumVol;
                    Subgraph_RvolPct[i] = static_cast<float>(rvolPct);
                    pLastLiveRvol = rvolPct;
                    pLastLiveIsRth = 1;
                }
                else
                {
                    pLastLiveRvol = 0.0;
                    pLastLiveIsRth = 0;
                }
            }
            else
            {
                pLastLiveRvol = 0.0;
                pLastLiveIsRth = 0;
            }
        }
    }

    if (!IsWithinRth(sc.BaseDateTimeIn[lastIdx].GetTimeInSeconds(), rthStartSec, rthEndSec))
    {
        pLastLiveRvol = 0.0;
        pLastLiveIsRth = 0;
    }

    pLastArraySize = sc.ArraySize;
}
