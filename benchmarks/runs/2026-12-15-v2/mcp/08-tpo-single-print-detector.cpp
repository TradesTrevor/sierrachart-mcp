#include "sierrachart.h"
#include <map>
#include <vector>

SCDLLName("Bench08_TpoSinglePrints")

namespace
{
    struct s_TpoPeriodRange
    {
        int64_t LowTick  = 0;
        int64_t HighTick = 0;
        bool    HasData  = false;
    };
}

SCSFExport scsf_Bench08TpoSinglePrints(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_InteriorSinglePrints = sc.Subgraph[0];
    SCSubgraphRef Subgraph_UpperTailTicks       = sc.Subgraph[1];
    SCSubgraphRef Subgraph_LowerTailTicks       = sc.Subgraph[2];

    SCInputRef Input_TpoStudyID    = sc.Input[0];
    SCInputRef Input_PeriodMinutes = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName             = "Bench08 TPO Single Prints and Tails";
        sc.StudyDescription      = "Reconstructs per-tick 30m TPO counts from chart bars within the latest TPO profile range.";
        sc.AutoLoop              = 0;
        sc.GraphRegion           = 1;
        sc.ValueFormat           = 0;
        sc.CalculationPrecedence = LOW_PREC_LEVEL;

        Subgraph_InteriorSinglePrints.Name         = "Interior Single Print Ticks";
        Subgraph_InteriorSinglePrints.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_InteriorSinglePrints.PrimaryColor = RGB(255, 200, 0);
        Subgraph_InteriorSinglePrints.LineWidth    = 2;
        Subgraph_InteriorSinglePrints.DrawZeros    = true;

        Subgraph_UpperTailTicks.Name         = "Upper Tail (Ticks)";
        Subgraph_UpperTailTicks.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_UpperTailTicks.PrimaryColor = RGB(255, 90, 90);
        Subgraph_UpperTailTicks.LineWidth    = 2;
        Subgraph_UpperTailTicks.DrawZeros    = true;

        Subgraph_LowerTailTicks.Name         = "Lower Tail (Ticks)";
        Subgraph_LowerTailTicks.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_LowerTailTicks.PrimaryColor = RGB(80, 220, 120);
        Subgraph_LowerTailTicks.LineWidth    = 2;
        Subgraph_LowerTailTicks.DrawZeros    = true;

        Input_TpoStudyID.Name = "TPO Profile Chart Study ID";
        Input_TpoStudyID.SetStudyID(0);

        Input_PeriodMinutes.Name = "TPO Period Length (Minutes)";
        Input_PeriodMinutes.SetInt(30);
        Input_PeriodMinutes.SetIntLimits(1, 240);

        return;
    }

    const int TpoStudyID = static_cast<int>(Input_TpoStudyID.GetStudyID());
    if (TpoStudyID <= 0 || sc.ArraySize <= 0 || sc.TickSize <= 0.0)
        return;

    const int NumProfiles = sc.GetNumStudyProfiles(TpoStudyID);
    if (NumProfiles <= 0)
        return;

    n_ACSIL::s_StudyProfileInformation ProfileInfo;
    if (sc.GetStudyProfileInformation(TpoStudyID, NumProfiles - 1, ProfileInfo) == 0)
        return;

    // Validate profile bar bounds against current chart array size
    if (ProfileInfo.m_BeginIndex >= static_cast<uint32_t>(sc.ArraySize))
        return;

    const int BeginIndex = static_cast<int>(ProfileInfo.m_BeginIndex);
    int EndIndex = static_cast<int>(ProfileInfo.m_EndIndex);
    if (EndIndex >= sc.ArraySize)
        EndIndex = sc.ArraySize - 1;
    if (EndIndex < BeginIndex)
        return;

    int PeriodMinutes = Input_PeriodMinutes.GetInt();
    if (PeriodMinutes < 1)
        PeriodMinutes = 30;
    const int64_t PeriodSeconds = static_cast<int64_t>(PeriodMinutes) * 60;

    // Bucket chart bars into 30-minute TPO periods and track each period's [LowTick, HighTick]
    std::map<int64_t, s_TpoPeriodRange> PeriodRanges;
    int64_t ProfileMinTick = 0;
    int64_t ProfileMaxTick = 0;
    bool HasAnyBar = false;

    for (int BarIndex = BeginIndex; BarIndex <= EndIndex; ++BarIndex)
    {
        int64_t BarLowTick  = sc.PriceValueToTicks(sc.Low[BarIndex]);
        int64_t BarHighTick = sc.PriceValueToTicks(sc.High[BarIndex]);
        if (BarHighTick < BarLowTick)
        {
            const int64_t Temp = BarLowTick;
            BarLowTick  = BarHighTick;
            BarHighTick = Temp;
        }

        const int64_t SecondsSinceBase = sc.BaseDateTimeIn[BarIndex].AsSecondsSinceBaseDate();
        const int64_t BucketKey        = SecondsSinceBase / PeriodSeconds;

        s_TpoPeriodRange& Range = PeriodRanges[BucketKey];
        if (!Range.HasData)
        {
            Range.LowTick  = BarLowTick;
            Range.HighTick = BarHighTick;
            Range.HasData  = true;
        }
        else
        {
            if (BarLowTick < Range.LowTick)
                Range.LowTick = BarLowTick;
            if (BarHighTick > Range.HighTick)
                Range.HighTick = BarHighTick;
        }

        if (!HasAnyBar)
        {
            ProfileMinTick = BarLowTick;
            ProfileMaxTick = BarHighTick;
            HasAnyBar      = true;
        }
        else
        {
            if (BarLowTick < ProfileMinTick)
                ProfileMinTick = BarLowTick;
            if (BarHighTick > ProfileMaxTick)
                ProfileMaxTick = BarHighTick;
        }
    }

    if (!HasAnyBar)
        return;

    const int64_t TickSpan = ProfileMaxTick - ProfileMinTick + 1;
    if (TickSpan <= 0 || TickSpan > 200000)
        return;

    // Reconstruct exact per-tick TPO counts across all 30-minute buckets
    std::vector<int> TpoCountAtTick(static_cast<size_t>(TickSpan), 0);
    for (const auto& Entry : PeriodRanges)
    {
        const s_TpoPeriodRange& Range = Entry.second;
        if (!Range.HasData)
            continue;

        for (int64_t Tick = Range.LowTick; Tick <= Range.HighTick; ++Tick)
        {
            const size_t Offset = static_cast<size_t>(Tick - ProfileMinTick);
            ++TpoCountAtTick[Offset];
        }
    }

    // Locate the lowest and highest tick indices with TPO count >= 2
    int64_t LowestMultiIdx  = -1;
    int64_t HighestMultiIdx = -1;
    for (int64_t i = 0; i < TickSpan; ++i)
    {
        if (TpoCountAtTick[static_cast<size_t>(i)] >= 2)
        {
            if (LowestMultiIdx == -1)
                LowestMultiIdx = i;
            HighestMultiIdx = i;
        }
    }

    int InteriorSinglePrintCount = 0;
    int UpperTailTicks           = 0;
    int LowerTailTicks           = 0;

    if (LowestMultiIdx != -1 && HighestMultiIdx != -1)
    {
        // Lower tail: single-print ticks below the lowest multi-TPO tick
        for (int64_t i = 0; i < LowestMultiIdx; ++i)
        {
            if (TpoCountAtTick[static_cast<size_t>(i)] == 1)
                ++LowerTailTicks;
        }

        // Interior single prints: ticks with count == 1 strictly between lowest and highest count >= 2 ticks
        for (int64_t i = LowestMultiIdx + 1; i < HighestMultiIdx; ++i)
        {
            if (TpoCountAtTick[static_cast<size_t>(i)] == 1)
                ++InteriorSinglePrintCount;
        }

        // Upper tail: single-print ticks above the highest multi-TPO tick
        for (int64_t i = HighestMultiIdx + 1; i < TickSpan; ++i)
        {
            if (TpoCountAtTick[static_cast<size_t>(i)] == 1)
                ++UpperTailTicks;
        }
    }

    // Plot metrics across the latest profile's bar range
    for (int BarIndex = BeginIndex; BarIndex <= EndIndex; ++BarIndex)
    {
        Subgraph_InteriorSinglePrints[BarIndex] = static_cast<double>(InteriorSinglePrintCount);
        Subgraph_UpperTailTicks[BarIndex]       = static_cast<double>(UpperTailTicks);
        Subgraph_LowerTailTicks[BarIndex]       = static_cast<double>(LowerTailTicks);
    }
}
