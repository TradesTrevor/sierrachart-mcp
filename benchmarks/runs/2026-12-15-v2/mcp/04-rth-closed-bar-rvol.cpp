#include "sierrachart.h"
#include <algorithm>
#include <vector>

SCDLLName("Bench04_RthRvol")

namespace
{
    constexpr int kRvolStatePtrKey = 1;

    struct s_TimeCumVol
    {
        int TimeSec = 0;
        double CumVol = 0.0;
    };

    struct s_RthSessionData
    {
        int TradingDay = 0;
        std::vector<s_TimeCumVol> Buckets;
    };

    struct s_RvolCacheState
    {
        int LastProcessedClosedBar = -1;
        int LastLookbackSessions = -1;
        int LastRthStartSec = -1;
        int LastRthEndSec = -1;
        std::vector<s_RthSessionData> Sessions;
    };

    double LookupSessionCumVolAtOrBefore(const s_RthSessionData& session, int targetTimeSec, bool& outFound)
    {
        outFound = false;
        if (session.Buckets.empty())
        {
            return 0.0;
        }

        auto it = std::upper_bound(
            session.Buckets.begin(),
            session.Buckets.end(),
            targetTimeSec,
            [](int lhsTime, const s_TimeCumVol& rhs)
            {
                return lhsTime < rhs.TimeSec;
            }
        );

        if (it == session.Buckets.begin())
        {
            return 0.0;
        }

        --it;
        outFound = true;
        return it->CumVol;
    }

    double ComputeRvolPercentForSessionPoint(
        const std::vector<s_RthSessionData>& sessions,
        size_t currentSessionIdx,
        int targetTimeSec,
        double currentCumVol,
        int lookbackSessions)
    {
        if (currentSessionIdx == 0 || lookbackSessions <= 0)
        {
            return 0.0;
        }

        const size_t firstPriorIdx = (currentSessionIdx > static_cast<size_t>(lookbackSessions))
            ? (currentSessionIdx - static_cast<size_t>(lookbackSessions))
            : 0;

        double priorCumSum = 0.0;
        int validPriorCount = 0;

        for (size_t s = firstPriorIdx; s < currentSessionIdx; ++s)
        {
            bool foundBucket = false;
            const double priorCum = LookupSessionCumVolAtOrBefore(sessions[s], targetTimeSec, foundBucket);
            if (foundBucket && priorCum > 0.0)
            {
                priorCumSum += priorCum;
                ++validPriorCount;
            }
        }

        if (validPriorCount <= 0 || priorCumSum <= 0.0)
        {
            return 0.0;
        }

        const double avgCum = priorCumSum / static_cast<double>(validPriorCount);
        if (avgCum <= 0.0)
        {
            return 0.0;
        }

        return 100.0 * (currentCumVol / avgCum);
    }
}

SCSFExport scsf_Bench04RthRvol(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_RvolPct = sc.Subgraph[0];
    SCSubgraphRef Subgraph_Ref100  = sc.Subgraph[1];

    SCInputRef Input_LookbackSessions = sc.Input[0];
    SCInputRef Input_RthStartTime     = sc.Input[1];
    SCInputRef Input_RthEndTime       = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench04 Replay-Safe RTH Closed-Bar RVOL";
        sc.StudyDescription = "Computes cumulative RTH relative volume (%) comparing closed-bar cumulative volume against prior N sessions at the same time-of-day bucket.";
        sc.GraphRegion = 1;
        sc.AutoLoop = 0;

        Subgraph_RvolPct.Name = "RTH RVOL (%)";
        Subgraph_RvolPct.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_RvolPct.PrimaryColor = RGB(0, 200, 255);
        Subgraph_RvolPct.LineWidth = 2;
        Subgraph_RvolPct.DrawZeros = false;

        Subgraph_Ref100.Name = "100% Reference";
        Subgraph_Ref100.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Ref100.LineStyle = LINESTYLE_DASH;
        Subgraph_Ref100.PrimaryColor = RGB(160, 160, 160);
        Subgraph_Ref100.LineWidth = 1;
        Subgraph_Ref100.DrawZeros = true;

        Input_LookbackSessions.Name = "Lookback RTH Sessions";
        Input_LookbackSessions.SetInt(20);
        Input_LookbackSessions.SetIntLimits(1, 250);

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        return;
    }

    void*& r_CachePtr = sc.GetPersistentPointer(kRvolStatePtrKey);

    if (sc.LastCallToFunction)
    {
        auto* pCache = static_cast<s_RvolCacheState*>(r_CachePtr);
        if (pCache != nullptr)
        {
            delete pCache;
            r_CachePtr = nullptr;
        }
        return;
    }

    if (sc.ArraySize <= 0)
    {
        return;
    }

    auto* pCache = static_cast<s_RvolCacheState*>(r_CachePtr);
    if (pCache == nullptr)
    {
        pCache = new s_RvolCacheState();
        r_CachePtr = pCache;
    }

    const int lookbackSessions = Input_LookbackSessions.GetInt();
    const int rthStartSec = Input_RthStartTime.GetTime();
    const int rthEndSec = Input_RthEndTime.GetTime();

    // Exclude the rightmost forming bar (sc.ArraySize - 1) from cumulative volume
    // so live updates and Chart Replay never suffer a bar-open sawtooth drop.
    const int lastClosedBarIndex = sc.ArraySize - 2;

    const bool needFullRebuild = sc.IsFullRecalculation
        || pCache->LastLookbackSessions != lookbackSessions
        || pCache->LastRthStartSec != rthStartSec
        || pCache->LastRthEndSec != rthEndSec
        || pCache->LastProcessedClosedBar > lastClosedBarIndex;

    if (needFullRebuild)
    {
        pCache->Sessions.clear();
        pCache->LastProcessedClosedBar = -1;
        pCache->LastLookbackSessions = lookbackSessions;
        pCache->LastRthStartSec = rthStartSec;
        pCache->LastRthEndSec = rthEndSec;
    }

    const int startClosedBar = pCache->LastProcessedClosedBar + 1;
    for (int i = startClosedBar; i <= lastClosedBarIndex; ++i)
    {
        Subgraph_Ref100[i] = 100.0;

        const SCDateTime barDt = sc.BaseDateTimeIn[i];
        const int timeSec = barDt.GetTimeInSeconds();
        const bool inRth = (timeSec >= rthStartSec && timeSec <= rthEndSec);

        if (!inRth)
        {
            Subgraph_RvolPct[i] = 0.0;
            continue;
        }

        const int tradingDay = sc.GetTradingDayDate(barDt);
        if (pCache->Sessions.empty() || pCache->Sessions.back().TradingDay != tradingDay)
        {
            s_RthSessionData newSession;
            newSession.TradingDay = tradingDay;
            pCache->Sessions.push_back(newSession);
        }

        s_RthSessionData& currentSession = pCache->Sessions.back();
        const double prevCumVol = currentSession.Buckets.empty() ? 0.0 : currentSession.Buckets.back().CumVol;
        const double barVol = static_cast<double>(sc.Volume[i]);
        const double newCumVol = prevCumVol + (barVol > 0.0 ? barVol : 0.0);

        if (!currentSession.Buckets.empty() && currentSession.Buckets.back().TimeSec == timeSec)
        {
            currentSession.Buckets.back().CumVol = newCumVol;
        }
        else
        {
            s_TimeCumVol entry;
            entry.TimeSec = timeSec;
            entry.CumVol = newCumVol;
            currentSession.Buckets.push_back(entry);
        }

        const size_t sessionIdx = pCache->Sessions.size() - 1;
        const double rvolPct = ComputeRvolPercentForSessionPoint(
            pCache->Sessions,
            sessionIdx,
            timeSec,
            newCumVol,
            lookbackSessions
        );
        Subgraph_RvolPct[i] = rvolPct;
    }

    pCache->LastProcessedClosedBar = lastClosedBarIndex;

    // Handle the currently forming bar (sc.ArraySize - 1) without adding its partial volume:
    // carry forward the closed-bar cumulative RVOL from the latest closed RTH bar of the same session.
    const int liveIdx = sc.ArraySize - 1;
    Subgraph_Ref100[liveIdx] = 100.0;

    const SCDateTime liveDt = sc.BaseDateTimeIn[liveIdx];
    const int liveTimeSec = liveDt.GetTimeInSeconds();
    const bool liveInRth = (liveTimeSec >= rthStartSec && liveTimeSec <= rthEndSec);

    if (!liveInRth)
    {
        Subgraph_RvolPct[liveIdx] = 0.0;
        return;
    }

    const int liveTradingDay = sc.GetTradingDayDate(liveDt);
    if (!pCache->Sessions.empty() && pCache->Sessions.back().TradingDay == liveTradingDay && !pCache->Sessions.back().Buckets.empty())
    {
        const s_RthSessionData& todaySession = pCache->Sessions.back();
        const s_TimeCumVol& lastClosedBucket = todaySession.Buckets.back();
        const size_t sessionIdx = pCache->Sessions.size() - 1;
        Subgraph_RvolPct[liveIdx] = ComputeRvolPercentForSessionPoint(
            pCache->Sessions,
            sessionIdx,
            lastClosedBucket.TimeSec,
            lastClosedBucket.CumVol,
            lookbackSessions
        );
    }
    else
    {
        // First forming bar of a new RTH session: no closed RTH bar yet
        Subgraph_RvolPct[liveIdx] = 0.0;
    }
}
