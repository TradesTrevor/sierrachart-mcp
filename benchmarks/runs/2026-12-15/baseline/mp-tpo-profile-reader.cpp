#include "sierrachart.h"

#include <algorithm>
#include <cstdint>

SCDLLName("Bench_MpTpoSummary")

SCSFExport scsf_BenchMpTpoSummary(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Poc = sc.Subgraph[0];
    SCSubgraphRef Subgraph_Vah = sc.Subgraph[1];
    SCSubgraphRef Subgraph_Val = sc.Subgraph[2];
    SCSubgraphRef Subgraph_PocRatio = sc.Subgraph[3];

    SCInputRef Input_TpoStudyID = sc.Input[0];
    SCInputRef Input_RthStart = sc.Input[1];
    SCInputRef Input_RthEnd = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench Market Profile TPO Summary";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.CalculationPrecedence = LOW_PREC_LEVEL;

        Subgraph_Poc.Name = "TPO POC";
        Subgraph_Poc.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Poc.PrimaryColor = RGB(255, 215, 0);
        Subgraph_Poc.LineWidth = 2;

        Subgraph_Vah.Name = "TPO VAH";
        Subgraph_Vah.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Vah.PrimaryColor = RGB(80, 190, 255);
        Subgraph_Vah.LineWidth = 1;

        Subgraph_Val.Name = "TPO VAL";
        Subgraph_Val.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Val.PrimaryColor = RGB(255, 120, 120);
        Subgraph_Val.LineWidth = 1;

        Subgraph_PocRatio.Name = "POC Position Ratio";
        Subgraph_PocRatio.DrawStyle = DRAWSTYLE_IGNORE;

        Input_TpoStudyID.Name = "TPO Profile Chart Study ID";
        Input_TpoStudyID.SetStudyID(0);

        Input_RthStart.Name = "RTH Session Start Time";
        Input_RthStart.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_RthEnd.Name = "RTH Session End Time";
        Input_RthEnd.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int TpoStudyID = Input_TpoStudyID.GetStudyID();
    if (TpoStudyID <= 0)
        return;

    const int NumProfiles = sc.GetNumStudyProfiles(TpoStudyID);
    if (NumProfiles <= 0)
        return;

    n_ACSIL::s_StudyProfileInformation ProfileInfo;
    if (sc.GetStudyProfileInformation(TpoStudyID, NumProfiles - 1, ProfileInfo) == 0)
        return;

    const uint32_t ArraySizeU = static_cast<uint32_t>(sc.ArraySize);
    if (ProfileInfo.m_BeginIndex >= ArraySizeU)
        return;

    const uint32_t BeginIdx = ProfileInfo.m_BeginIndex;
    uint32_t EndIdx = ProfileInfo.m_EndIndex;
    if (EndIdx >= ArraySizeU)
        EndIdx = ArraySizeU - 1;
    if (EndIdx < BeginIdx)
        return;

    const int RthStartSec = Input_RthStart.GetTime();
    const int RthEndSec = Input_RthEnd.GetTime();

    bool HasFullBounds = false;
    double FullHigh = 0.0;
    double FullLow = 0.0;

    bool HasRthBounds = false;
    double RthHigh = 0.0;
    double RthLow = 0.0;

    for (uint32_t idx = BeginIdx; idx <= EndIdx; ++idx)
    {
        const int BarIndex = static_cast<int>(idx);
        const double BarHigh = static_cast<double>(sc.High[BarIndex]);
        const double BarLow = static_cast<double>(sc.Low[BarIndex]);

        if (!HasFullBounds)
        {
            FullHigh = BarHigh;
            FullLow = BarLow;
            HasFullBounds = true;
        }
        else
        {
            FullHigh = (std::max)(FullHigh, BarHigh);
            FullLow = (std::min)(FullLow, BarLow);
        }

        const int BarTimeSec = sc.BaseDateTimeIn[BarIndex].GetTime();
        if (BarTimeSec >= RthStartSec && BarTimeSec <= RthEndSec)
        {
            if (!HasRthBounds)
            {
                RthHigh = BarHigh;
                RthLow = BarLow;
                HasRthBounds = true;
            }
            else
            {
                RthHigh = (std::max)(RthHigh, BarHigh);
                RthLow = (std::min)(RthLow, BarLow);
            }
        }
    }

    if (!HasFullBounds)
        return;

    const double ProfileHigh = HasRthBounds ? RthHigh : FullHigh;
    const double ProfileLow = HasRthBounds ? RthLow : FullLow;

    const double TpoPoc = static_cast<double>(ProfileInfo.m_TPOPOCPrice);
    const double TpoVah = static_cast<double>(ProfileInfo.m_TPOValueAreaHigh);
    const double TpoVal = static_cast<double>(ProfileInfo.m_TPOValueAreaLow);

    const int64_t HighTicks = sc.PriceValueToTicks(ProfileHigh);
    const int64_t LowTicks = sc.PriceValueToTicks(ProfileLow);
    const int64_t PocTicks = sc.PriceValueToTicks(TpoPoc);
    const int64_t RangeTicks = HighTicks - LowTicks;

    double PocPositionRatio = 0.5;
    if (RangeTicks > 0)
    {
        PocPositionRatio = static_cast<double>(PocTicks - LowTicks) / static_cast<double>(RangeTicks);
        PocPositionRatio = (std::max)(0.0, (std::min)(1.0, PocPositionRatio));
    }

    for (uint32_t idx = BeginIdx; idx <= EndIdx; ++idx)
    {
        const int BarIndex = static_cast<int>(idx);
        Subgraph_Poc[BarIndex] = static_cast<float>(TpoPoc);
        Subgraph_Vah[BarIndex] = static_cast<float>(TpoVah);
        Subgraph_Val[BarIndex] = static_cast<float>(TpoVal);
        Subgraph_PocRatio[BarIndex] = static_cast<float>(PocPositionRatio);
    }
}
