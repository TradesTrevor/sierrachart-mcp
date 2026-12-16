#include "sierrachart.h"
#include <cstdint>
#include <vector>

SCDLLName("Bench08_TpoSinglePrints")

SCSFExport scsf_Bench08TpoSinglePrints(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_SinglePrints = sc.Subgraph[0];
    SCSubgraphRef Subgraph_UpperTail    = sc.Subgraph[1];
    SCSubgraphRef Subgraph_LowerTail    = sc.Subgraph[2];

    SCInputRef Input_TpoStudyID        = sc.Input[0];
    SCInputRef Input_TpoPeriodMinutes  = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName              = "Market Profile Single Print & Tail Detector";
        sc.GraphRegion            = 1;
        sc.AutoLoop               = 0;
        sc.CalculationPrecedence  = LOW_PREC_LEVEL;

        Subgraph_SinglePrints.Name         = "Interior Single Prints (Ticks)";
        Subgraph_SinglePrints.DrawStyle    = DRAWSTYLE_BAR;
        Subgraph_SinglePrints.PrimaryColor = RGB(255, 196, 0);
        Subgraph_SinglePrints.LineWidth    = 2;

        Subgraph_UpperTail.Name         = "Upper Tail (Ticks)";
        Subgraph_UpperTail.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_UpperTail.PrimaryColor = RGB(255, 80, 80);
        Subgraph_UpperTail.LineWidth    = 2;

        Subgraph_LowerTail.Name         = "Lower Tail (Ticks)";
        Subgraph_LowerTail.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_LowerTail.PrimaryColor = RGB(0, 210, 130);
        Subgraph_LowerTail.LineWidth    = 2;

        Input_TpoStudyID.Name = "TPO Profile Chart Study ID";
        Input_TpoStudyID.SetStudyID(1);

        Input_TpoPeriodMinutes.Name = "TPO Period Length (Minutes)";
        Input_TpoPeriodMinutes.SetInt(30);
        Input_TpoPeriodMinutes.SetIntLimits(1, 1440);

        return;
    }

    if (sc.ArraySize <= 0 || sc.TickSize <= 0.0)
        return;

    const int tpoStudyID = Input_TpoStudyID.GetStudyID();
    if (tpoStudyID <= 0)
        return;

    int periodMinutes = Input_TpoPeriodMinutes.GetInt();
    if (periodMinutes <= 0)
        periodMinutes = 30;
    const int64_t periodSeconds = static_cast<int64_t>(periodMinutes) * 60LL;

    // Locate the latest profile from the user-selected TPO Profile Chart study
    n_ACSIL::s_StudyProfileInformation latestProfile;
    bool foundProfile = false;

    for (int profileIdx = 0; ; ++profileIdx)
    {
        n_ACSIL::s_StudyProfileInformation info;
        if (sc.GetStudyProfileInformation(tpoStudyID, profileIdx, info) == 0)
            break;

        if (!foundProfile || info.m_EndIndex >= latestProfile.m_EndIndex)
        {
            latestProfile = info;
            foundProfile = true;
        }
    }

    if (!foundProfile)
        return;

    int beginIdx = latestProfile.m_BeginIndex;
    int endIdx   = latestProfile.m_EndIndex;

    if (beginIdx < 0)
        beginIdx = 0;
    if (endIdx >= sc.ArraySize)
        endIdx = sc.ArraySize - 1;
    if (beginIdx > endIdx)
        return;

    // Determine exact tick range spanned by bars within the latest profile
    int minTick = sc.PriceValueToTicks(sc.Low[beginIdx]);
    int maxTick = sc.PriceValueToTicks(sc.High[beginIdx]);

    for (int i = beginIdx; i <= endIdx; ++i)
    {
        const int lowTick  = sc.PriceValueToTicks(sc.Low[i]);
        const int highTick = sc.PriceValueToTicks(sc.High[i]);

        if (lowTick < minTick)
            minTick = lowTick;
        if (highTick > maxTick)
            maxTick = highTick;
    }

    const int numTicks = maxTick - minTick + 1;
    if (numTicks <= 0 || numTicks > 200000)
        return;

    // Reconstruct per-tick TPO counts bucketed into 30-minute TPO periods
    std::vector<int> tpoCounts(static_cast<size_t>(numTicks), 0);
    std::vector<int64_t> lastPeriodAtTick(static_cast<size_t>(numTicks), -1);

    for (int i = beginIdx; i <= endIdx; ++i)
    {
        const int dateDays = sc.BaseDateTimeIn[i].GetDate();
        const int timeSecs = sc.BaseDateTimeIn[i].GetTimeInSeconds();
        const int64_t totalSeconds = static_cast<int64_t>(dateDays) * 86400LL + static_cast<int64_t>(timeSecs);
        const int64_t periodBucket = totalSeconds / periodSeconds;

        int barLowTick  = sc.PriceValueToTicks(sc.Low[i]);
        int barHighTick = sc.PriceValueToTicks(sc.High[i]);
        if (barLowTick > barHighTick)
        {
            const int tmp = barLowTick;
            barLowTick  = barHighTick;
            barHighTick = tmp;
        }

        if (barLowTick < minTick)
            barLowTick = minTick;
        if (barHighTick > maxTick)
            barHighTick = maxTick;

        for (int tick = barLowTick; tick <= barHighTick; ++tick)
        {
            const size_t offset = static_cast<size_t>(tick - minTick);
            if (lastPeriodAtTick[offset] != periodBucket)
            {
                lastPeriodAtTick[offset] = periodBucket;
                tpoCounts[offset] += 1;
            }
        }
    }

    // Find lowest and highest ticks with TPO count >= 2
    int lowestMultiTickIdx  = -1;
    int highestMultiTickIdx = -1;

    for (int idx = 0; idx < numTicks; ++idx)
    {
        if (tpoCounts[static_cast<size_t>(idx)] >= 2)
        {
            if (lowestMultiTickIdx == -1)
                lowestMultiTickIdx = idx;
            highestMultiTickIdx = idx;
        }
    }

    int interiorSinglePrints = 0;
    int upperTailTicks       = 0;
    int lowerTailTicks       = 0;

    if (lowestMultiTickIdx != -1 && highestMultiTickIdx != -1)
    {
        for (int idx = lowestMultiTickIdx + 1; idx < highestMultiTickIdx; ++idx)
        {
            if (tpoCounts[static_cast<size_t>(idx)] == 1)
                interiorSinglePrints += 1;
        }

        for (int idx = 0; idx < lowestMultiTickIdx; ++idx)
        {
            if (tpoCounts[static_cast<size_t>(idx)] == 1)
                lowerTailTicks += 1;
        }

        for (int idx = highestMultiTickIdx + 1; idx < numTicks; ++idx)
        {
            if (tpoCounts[static_cast<size_t>(idx)] == 1)
                upperTailTicks += 1;
        }
    }

    // Plot metrics across the latest profile range
    for (int i = beginIdx; i <= endIdx; ++i)
    {
        Subgraph_SinglePrints[i] = static_cast<float>(interiorSinglePrints);
        Subgraph_UpperTail[i]    = static_cast<float>(upperTailTicks);
        Subgraph_LowerTail[i]    = static_cast<float>(lowerTailTicks);
    }
}
