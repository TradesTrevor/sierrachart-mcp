#include "sierrachart.h"
#include <algorithm>

SCDLLName("Bench02_MpTpoSummary")

SCSFExport scsf_Bench02MpTpoSummary(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_TpoPoc      = sc.Subgraph[0];
    SCSubgraphRef Subgraph_TpoVah      = sc.Subgraph[1];
    SCSubgraphRef Subgraph_TpoVal      = sc.Subgraph[2];
    SCSubgraphRef Subgraph_RangeTicks  = sc.Subgraph[3];
    SCSubgraphRef Subgraph_PocLocRatio = sc.Subgraph[4];

    SCInputRef Input_TpoStudyID        = sc.Input[0];
    SCInputRef Input_RthStartTime      = sc.Input[1];
    SCInputRef Input_RthEndTime        = sc.Input[2];
    SCInputRef Input_FilterRthProfiles = sc.Input[3];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench02 MP TPO Profile Summary";
        sc.StudyDescription = "Reads all profiles from a TPO Profile Chart study, validates bar bounds, computes latest profile tick range and POC location ratio, and plots TPO POC/VAH/VAL.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.CalculationPrecedence = LOW_PREC_LEVEL;

        Subgraph_TpoPoc.Name = "TPO POC";
        Subgraph_TpoPoc.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_TpoPoc.PrimaryColor = RGB(255, 200, 0);
        Subgraph_TpoPoc.LineWidth = 2;
        Subgraph_TpoPoc.DrawZeros = false;

        Subgraph_TpoVah.Name = "TPO VAH";
        Subgraph_TpoVah.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_TpoVah.PrimaryColor = RGB(0, 190, 255);
        Subgraph_TpoVah.LineWidth = 1;
        Subgraph_TpoVah.DrawZeros = false;

        Subgraph_TpoVal.Name = "TPO VAL";
        Subgraph_TpoVal.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_TpoVal.PrimaryColor = RGB(0, 190, 255);
        Subgraph_TpoVal.LineWidth = 1;
        Subgraph_TpoVal.DrawZeros = false;

        Subgraph_RangeTicks.Name = "Latest Profile Range (Ticks)";
        Subgraph_RangeTicks.DrawStyle = DRAWSTYLE_IGNORE;
        Subgraph_RangeTicks.DrawZeros = false;

        Subgraph_PocLocRatio.Name = "Latest POC Location Ratio";
        Subgraph_PocLocRatio.DrawStyle = DRAWSTYLE_IGNORE;
        Subgraph_PocLocRatio.DrawZeros = false;

        Input_TpoStudyID.Name = "TPO Profile Chart Study ID";
        Input_TpoStudyID.SetStudyID(1);

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        Input_FilterRthProfiles.Name = "Prefer RTH Profiles Only";
        Input_FilterRthProfiles.SetYesNo(0);

        return;
    }

    if (sc.ArraySize <= 0)
    {
        return;
    }

    const int tpoStudyID = Input_TpoStudyID.GetStudyID();
    if (tpoStudyID <= 0)
    {
        return;
    }

    const int numProfiles = sc.GetNumStudyProfiles(tpoStudyID);
    if (numProfiles <= 0)
    {
        return;
    }

    const int rthStartSec = Input_RthStartTime.GetTime();
    const int rthEndSec = Input_RthEndTime.GetTime();
    const bool filterRthOnly = (Input_FilterRthProfiles.GetYesNo() != 0);

    bool hasValidLatest = false;
    n_ACSIL::s_StudyProfileInformation latestProfile;
    int latestBeginIdx = 0;
    int latestEndIdx = 0;

    // Read all profiles from the target TPO study and validate bar bounds safely
    for (int profileIdx = 0; profileIdx < numProfiles; ++profileIdx)
    {
        n_ACSIL::s_StudyProfileInformation profileInfo;
        if (sc.GetStudyProfileInformation(tpoStudyID, profileIdx, profileInfo) == 0)
        {
            continue;
        }

        // Safely validate uint32_t bar index bounds against sc.ArraySize
        if (profileInfo.m_BeginIndex >= static_cast<uint32_t>(sc.ArraySize))
        {
            continue;
        }

        const int beginIdx = static_cast<int>(profileInfo.m_BeginIndex);
        int endIdx = (profileInfo.m_EndIndex >= static_cast<uint32_t>(sc.ArraySize))
            ? (sc.ArraySize - 1)
            : static_cast<int>(profileInfo.m_EndIndex);

        if (endIdx < beginIdx)
        {
            continue;
        }

        if (filterRthOnly)
        {
            const int profileStartSec = profileInfo.m_StartDateTime.GetTimeInSeconds();
            const bool isRthProfile = (rthStartSec <= rthEndSec)
                ? (profileStartSec >= rthStartSec && profileStartSec <= rthEndSec)
                : (profileStartSec >= rthStartSec || profileStartSec <= rthEndSec);
            if (!isRthProfile)
            {
                continue;
            }
        }

        latestProfile = profileInfo;
        latestBeginIdx = beginIdx;
        latestEndIdx = endIdx;
        hasValidLatest = true;
    }

    if (!hasValidLatest)
    {
        return;
    }

    // Compute latest profile metrics in double precision + integer ticks
    const double highestPrice = static_cast<double>(latestProfile.m_HighestPrice);
    const double lowestPrice  = static_cast<double>(latestProfile.m_LowestPrice);
    const double tpoPocPrice  = static_cast<double>(latestProfile.m_TPOPOCPrice);
    const double tpoVahPrice  = static_cast<double>(latestProfile.m_TPOValueAreaHigh);
    const double tpoValPrice  = static_cast<double>(latestProfile.m_TPOValueAreaLow);

    const double priceRange = highestPrice - lowestPrice;
    const int64_t rangeTicks = (priceRange > 0.0) ? sc.PriceValueToTicks(priceRange) : 0;

    double pocLocationRatio = 0.0;
    if (priceRange > 0.0)
    {
        pocLocationRatio = (tpoPocPrice - lowestPrice) / priceRange;
        pocLocationRatio = (std::max)(0.0, (std::min)(1.0, pocLocationRatio));
    }

    // Clear stale values before latest profile if needed on full recalculation
    if (sc.IsFullRecalculation)
    {
        for (int i = 0; i < latestBeginIdx; ++i)
        {
            Subgraph_TpoPoc[i] = 0.0;
            Subgraph_TpoVah[i] = 0.0;
            Subgraph_TpoVal[i] = 0.0;
            Subgraph_RangeTicks[i] = 0.0;
            Subgraph_PocLocRatio[i] = 0.0;
        }
    }

    const int plotStart = sc.IsFullRecalculation
        ? latestBeginIdx
        : (std::max)(latestBeginIdx, sc.UpdateStartIndex);
    const int plotEnd = (std::max)(latestEndIdx, sc.ArraySize - 1);

    for (int i = plotStart; i <= plotEnd && i < sc.ArraySize; ++i)
    {
        Subgraph_TpoPoc[i] = tpoPocPrice;
        Subgraph_TpoVah[i] = tpoVahPrice;
        Subgraph_TpoVal[i] = tpoValPrice;
        Subgraph_RangeTicks[i] = static_cast<double>(rangeTicks);
        Subgraph_PocLocRatio[i] = pocLocationRatio;
    }
}
