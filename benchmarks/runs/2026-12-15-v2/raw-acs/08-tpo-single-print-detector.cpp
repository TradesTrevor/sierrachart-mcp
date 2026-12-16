#include "sierrachart.h"
#include <vector>

SCDLLName("Bench08_TpoSinglePrints")

SCSFExport scsf_Bench08TpoSinglePrints(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_SinglePrints = sc.Subgraph[0];
    SCSubgraphRef Subgraph_UpperTail    = sc.Subgraph[1];
    SCSubgraphRef Subgraph_LowerTail    = sc.Subgraph[2];

    SCInputRef Input_TpoStudyID = sc.Input[0];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Market Profile Single Print & Tail Detector";
        sc.StudyDescription = "Reconstructs 30-minute TPO counts from chart bars for the latest TPO profile and reports interior single prints and tail lengths.";
        sc.GraphRegion = 1;
        sc.AutoLoop = 0;
        sc.CalculationPrecedence = LOW_PREC_LEVEL;

        Subgraph_SinglePrints.Name = "Interior Single Prints";
        Subgraph_SinglePrints.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_SinglePrints.PrimaryColor = RGB(255, 200, 0);
        Subgraph_SinglePrints.LineWidth = 2;

        Subgraph_UpperTail.Name = "Upper Tail (Ticks)";
        Subgraph_UpperTail.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_UpperTail.PrimaryColor = RGB(255, 80, 80);
        Subgraph_UpperTail.LineWidth = 2;

        Subgraph_LowerTail.Name = "Lower Tail (Ticks)";
        Subgraph_LowerTail.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_LowerTail.PrimaryColor = RGB(80, 220, 120);
        Subgraph_LowerTail.LineWidth = 2;

        Input_TpoStudyID.Name = "TPO Profile Chart Study ID";
        Input_TpoStudyID.SetStudyID(0);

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

    // Safely validate profile bar index bounds against sc.ArraySize
    int BeginIndex = static_cast<int>(ProfileInfo.m_BeginIndex);
    int EndIndex   = static_cast<int>(ProfileInfo.m_EndIndex);

    if (BeginIndex < 0)
        BeginIndex = 0;
    if (EndIndex >= sc.ArraySize)
        EndIndex = sc.ArraySize - 1;
    if (BeginIndex >= sc.ArraySize || BeginIndex > EndIndex)
        return;

    // Determine exact tick span across the profile's chart bars
    int64_t MinTick = sc.PriceValueToTicks(sc.Low[BeginIndex]);
    int64_t MaxTick = sc.PriceValueToTicks(sc.High[BeginIndex]);

    for (int i = BeginIndex + 1; i <= EndIndex; ++i)
    {
        const int64_t BarLowTick  = sc.PriceValueToTicks(sc.Low[i]);
        const int64_t BarHighTick = sc.PriceValueToTicks(sc.High[i]);

        if (BarLowTick < MinTick)
            MinTick = BarLowTick;
        if (BarHighTick > MaxTick)
            MaxTick = BarHighTick;
    }

    if (MaxTick < MinTick)
        return;

    const int64_t TickSpan = MaxTick - MinTick + 1;
    if (TickSpan <= 0 || TickSpan > 200000)
        return;

    const size_t NumTicks = static_cast<size_t>(TickSpan);
    std::vector<int> TpoCounts(NumTicks, 0);
    std::vector<int64_t> LastBucketAtTick(NumTicks, -1);

    // Reconstruct per-tick TPO counts bucketed into 30-minute (1800-second) periods
    constexpr int64_t TpoPeriodSeconds = 30 * 60;

    for (int i = BeginIndex; i <= EndIndex; ++i)
    {
        const int64_t PeriodBucket = sc.BaseDateTimeIn[i].AsSecondsSinceBaseDate() / TpoPeriodSeconds;
        int64_t BarLowTick  = sc.PriceValueToTicks(sc.Low[i]);
        int64_t BarHighTick = sc.PriceValueToTicks(sc.High[i]);

        if (BarLowTick > BarHighTick)
        {
            const int64_t Tmp = BarLowTick;
            BarLowTick = BarHighTick;
            BarHighTick = Tmp;
        }

        for (int64_t Tick = BarLowTick; Tick <= BarHighTick; ++Tick)
        {
            const size_t Offset = static_cast<size_t>(Tick - MinTick);
            if (Offset < NumTicks && LastBucketAtTick[Offset] != PeriodBucket)
            {
                LastBucketAtTick[Offset] = PeriodBucket;
                ++TpoCounts[Offset];
            }
        }
    }

    // Locate lowest and highest ticks with TPO count >= 2
    int LowestMultiIdx  = -1;
    int HighestMultiIdx = -1;

    for (size_t k = 0; k < NumTicks; ++k)
    {
        if (TpoCounts[k] >= 2)
        {
            if (LowestMultiIdx == -1)
                LowestMultiIdx = static_cast<int>(k);
            HighestMultiIdx = static_cast<int>(k);
        }
    }

    int InteriorSinglePrints = 0;
    int UpperTailTicks       = 0;
    int LowerTailTicks       = 0;

    if (LowestMultiIdx != -1 && HighestMultiIdx != -1)
    {
        // Lower tail: single-print ticks below the lowest multi-TPO tick
        for (int k = 0; k < LowestMultiIdx; ++k)
        {
            if (TpoCounts[static_cast<size_t>(k)] == 1)
                ++LowerTailTicks;
        }

        // Interior single prints: TPO count == 1 strictly between lowest and highest count >= 2
        for (int k = LowestMultiIdx + 1; k < HighestMultiIdx; ++k)
        {
            if (TpoCounts[static_cast<size_t>(k)] == 1)
                ++InteriorSinglePrints;
        }

        // Upper tail: single-print ticks above the highest multi-TPO tick
        for (int k = HighestMultiIdx + 1; k < static_cast<int>(NumTicks); ++k)
        {
            if (TpoCounts[static_cast<size_t>(k)] == 1)
                ++UpperTailTicks;
        }
    }

    // Plot metrics across the latest profile's bar range
    for (int i = BeginIndex; i <= EndIndex; ++i)
    {
        Subgraph_SinglePrints[i] = static_cast<double>(InteriorSinglePrints);
        Subgraph_UpperTail[i]    = static_cast<double>(UpperTailTicks);
        Subgraph_LowerTail[i]    = static_cast<double>(LowerTailTicks);
    }
}
