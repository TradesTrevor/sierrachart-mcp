#include "sierrachart.h"
#include <algorithm>
#include <vector>

SCDLLName("Bench04_RthRvol")

namespace
{
    constexpr int kRvolStatePointerKey = 1;

    struct TimeBucketEntry
    {
        int TimeSec = 0;
        double CumulativeVolume = 0.0;
    };

    struct SessionVolumeProfile
    {
        int TradingDay = 0;
        std::vector<TimeBucketEntry> Buckets;
        double TotalCumVolume = 0.0;
    };

    struct RvolPersistentState
    {
        std::vector<SessionVolumeProfile> Sessions;
        int LastProcessedClosedBar = -1;
        int LastLookbackSessions = 0;
        int LastRthStartSec = 0;
        int LastRthEndSec = 0;

        void Reset()
        {
            Sessions.clear();
            LastProcessedClosedBar = -1;
        }
    };

    bool IsTimeInRth(int timeSec, int rthStartSec, int rthEndSec)
    {
        return (timeSec >= rthStartSec && timeSec < rthEndSec);
    }

    double LookupSessionCumVolumeAtTime(const SessionVolumeProfile& session, int timeSec)
    {
        if (session.Buckets.empty())
            return 0.0;

        auto it = std::upper_bound(
            session.Buckets.begin(),
            session.Buckets.end(),
            timeSec,
            [](int targetSec, const TimeBucketEntry& entry)
            {
                return targetSec < entry.TimeSec;
            });

        if (it == session.Buckets.begin())
            return 0.0;

        --it;
        return it->CumulativeVolume;
    }

    double ComputeAveragePriorCumVolume(
        const std::vector<SessionVolumeProfile>& sessions,
        int currentTradingDay,
        int timeSec,
        int lookbackSessions)
    {
        double sumCumVol = 0.0;
        int count = 0;

        for (int idx = static_cast<int>(sessions.size()) - 1; idx >= 0 && count < lookbackSessions; --idx)
        {
            const SessionVolumeProfile& session = sessions[static_cast<size_t>(idx)];
            if (session.TradingDay >= currentTradingDay)
                continue;
            if (session.Buckets.empty())
                continue;

            sumCumVol += LookupSessionCumVolumeAtTime(session, timeSec);
            ++count;
        }

        if (count <= 0)
            return 0.0;

        return sumCumVol / static_cast<double>(count);
    }
}

SCSFExport scsf_Bench04RthRvol(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_RvolPct = sc.Subgraph[0];
    SCSubgraphRef Subgraph_RefLine100 = sc.Subgraph[1];

    SCInputRef Input_LookbackSessions = sc.Input[0];
    SCInputRef Input_RthStartTime = sc.Input[1];
    SCInputRef Input_RthEndTime = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Replay-Safe RTH Closed-Bar RVOL";
        sc.StudyDescription = "Cumulative RTH relative volume (%) comparing closed bars against prior N completed sessions.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 1;

        Subgraph_RvolPct.Name = "RVOL %";
        Subgraph_RvolPct.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_RvolPct.PrimaryColor = RGB(70, 195, 255);
        Subgraph_RvolPct.LineWidth = 2;
        Subgraph_RvolPct.DrawZeros = false;

        Subgraph_RefLine100.Name = "100% Reference";
        Subgraph_RefLine100.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_RefLine100.PrimaryColor = RGB(160, 160, 160);
        Subgraph_RefLine100.LineWidth = 1;
        Subgraph_RefLine100.DrawZeros = true;

        Input_LookbackSessions.Name = "Prior Completed Sessions (N)";
        Input_LookbackSessions.SetInt(20);
        Input_LookbackSessions.SetIntLimits(1, 250);

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        return;
    }

    if (sc.LastCallToFunction)
    {
        RvolPersistentState* p_State =
            static_cast<RvolPersistentState*>(sc.GetPersistentPointer(kRvolStatePointerKey));
        if (p_State != nullptr)
        {
            delete p_State;
            sc.SetPersistentPointer(kRvolStatePointerKey, nullptr);
        }
        return;
    }

    const int arraySize = sc.ArraySize;
    if (arraySize <= 0)
        return;

    RvolPersistentState* p_State =
        static_cast<RvolPersistentState*>(sc.GetPersistentPointer(kRvolStatePointerKey));
    if (p_State == nullptr)
    {
        p_State = new RvolPersistentState();
        sc.SetPersistentPointer(kRvolStatePointerKey, p_State);
    }

    const int lookbackSessions = (std::max)(1, Input_LookbackSessions.GetInt());
    const int rthStartSec = Input_RthStartTime.GetTime();
    const int rthEndSec = Input_RthEndTime.GetTime();

    const bool paramsChanged = (p_State->LastLookbackSessions != lookbackSessions)
        || (p_State->LastRthStartSec != rthStartSec)
        || (p_State->LastRthEndSec != rthEndSec);

    const bool needFullRebuild = sc.IsFullRecalculation
        || paramsChanged
        || (sc.UpdateStartIndex == 0)
        || (sc.UpdateStartIndex <= p_State->LastProcessedClosedBar)
        || (p_State->LastProcessedClosedBar >= arraySize - 1);

    if (needFullRebuild)
    {
        p_State->Reset();
        p_State->LastLookbackSessions = lookbackSessions;
        p_State->LastRthStartSec = rthStartSec;
        p_State->LastRthEndSec = rthEndSec;
    }

    // 1. Process all newly closed bars (strictly < arraySize - 1).
    const int lastClosedBarIndex = arraySize - 2;
    const int startClosedBar = p_State->LastProcessedClosedBar + 1;

    for (int i = startClosedBar; i <= lastClosedBarIndex; ++i)
    {
        Subgraph_RefLine100[i] = 100.0;

        const SCDateTime barDt = sc.BaseDateTimeIn[i];
        const int tradingDay = sc.GetTradingDayDate(barDt);
        const int timeSec = barDt.GetTimeInSeconds();

        if (!IsTimeInRth(timeSec, rthStartSec, rthEndSec))
        {
            Subgraph_RvolPct[i] = 0.0;
            continue;
        }

        if (p_State->Sessions.empty() || p_State->Sessions.back().TradingDay != tradingDay)
        {
            SessionVolumeProfile newSession;
            newSession.TradingDay = tradingDay;
            p_State->Sessions.push_back(newSession);
        }

        SessionVolumeProfile& currentSession = p_State->Sessions.back();
        currentSession.TotalCumVolume += static_cast<double>(sc.Volume[i]);

        if (!currentSession.Buckets.empty() && currentSession.Buckets.back().TimeSec == timeSec)
        {
            currentSession.Buckets.back().CumulativeVolume = currentSession.TotalCumVolume;
        }
        else
        {
            TimeBucketEntry entry;
            entry.TimeSec = timeSec;
            entry.CumulativeVolume = currentSession.TotalCumVolume;
            currentSession.Buckets.push_back(entry);
        }

        const double avgPriorCum = ComputeAveragePriorCumVolume(
            p_State->Sessions, tradingDay, timeSec, lookbackSessions);

        if (avgPriorCum > 0.0)
            Subgraph_RvolPct[i] = 100.0 * (currentSession.TotalCumVolume / avgPriorCum);
        else
            Subgraph_RvolPct[i] = 0.0;
    }

    if (lastClosedBarIndex >= p_State->LastProcessedClosedBar)
        p_State->LastProcessedClosedBar = lastClosedBarIndex;

    // 2. Live forming bar (arraySize - 1): exclude currently forming bar volume & bucket
    //    to avoid bar-open sawtooth drops. Compare closed-bar cumulative volume today
    //    against the historical average at the last closed RTH bar's time-of-day bucket.
    const int liveIndex = arraySize - 1;
    Subgraph_RefLine100[liveIndex] = 100.0;

    const SCDateTime liveDt = sc.BaseDateTimeIn[liveIndex];
    const int liveTradingDay = sc.GetTradingDayDate(liveDt);
    const int liveTimeSec = liveDt.GetTimeInSeconds();

    if (!IsTimeInRth(liveTimeSec, rthStartSec, rthEndSec))
    {
        Subgraph_RvolPct[liveIndex] = 0.0;
        return;
    }

    if (!p_State->Sessions.empty()
        && p_State->Sessions.back().TradingDay == liveTradingDay
        && !p_State->Sessions.back().Buckets.empty())
    {
        const SessionVolumeProfile& todaySession = p_State->Sessions.back();
        const TimeBucketEntry& lastClosedBucket = todaySession.Buckets.back();
        const double todayClosedCum = lastClosedBucket.CumulativeVolume;
        const double avgPriorCum = ComputeAveragePriorCumVolume(
            p_State->Sessions, liveTradingDay, lastClosedBucket.TimeSec, lookbackSessions);

        if (avgPriorCum > 0.0)
            Subgraph_RvolPct[liveIndex] = 100.0 * (todayClosedCum / avgPriorCum);
        else
            Subgraph_RvolPct[liveIndex] = 0.0;
    }
    else
    {
        // First RTH bar of the session is still forming: no closed RTH bar yet today.
        Subgraph_RvolPct[liveIndex] = 0.0;
    }
}
