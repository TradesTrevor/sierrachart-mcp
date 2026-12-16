#include "sierrachart.h"
#include <algorithm>
#include <cstdint>

SCDLLName("Bench02_MpTpoSummary")

SCSFExport scsf_Bench02MpTpoSummary(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_TpoPoc = sc.Subgraph[0];
    SCSubgraphRef Subgraph_TpoVah = sc.Subgraph[1];
    SCSubgraphRef Subgraph_TpoVal = sc.Subgraph[2];
    SCSubgraphRef Subgraph_RangeTicks = sc.Subgraph[3];
    SCSubgraphRef Subgraph_PocRatio = sc.Subgraph[4];

    SCInputRef Input_TpoStudyID = sc.Input[0];
    SCInputRef Input_RthStartTime = sc.Input[1];
    SCInputRef Input_RthEndTime = sc.Input[2];
    SCInputRef Input_FilterRthProfilesOnly = sc.Input[3];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Market Profile TPO Session Summary";
        sc.StudyDescription = "Reads TPO Profile Chart study profiles and plots latest TPO POC, VAH, and VAL.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.CalculationPrecedence = LOW_PREC_LEVEL;

        Subgraph_TpoPoc.Name = "TPO POC";
        Subgraph_TpoPoc.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_TpoPoc.PrimaryColor = RGB(255, 215, 0);
        Subgraph_TpoPoc.LineWidth = 2;
        Subgraph_TpoPoc.DrawZeros = false;

        Subgraph_TpoVah.Name = "TPO VAH";
        Subgraph_TpoVah.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_TpoVah.PrimaryColor = RGB(80, 190, 255);
        Subgraph_TpoVah.LineWidth = 1;
        Subgraph_TpoVah.DrawZeros = false;

        Subgraph_TpoVal.Name = "TPO VAL";
        Subgraph_TpoVal.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_TpoVal.PrimaryColor = RGB(255, 120, 90);
        Subgraph_TpoVal.LineWidth = 1;
        Subgraph_TpoVal.DrawZeros = false;

        Subgraph_RangeTicks.Name = "Latest Profile Range (Ticks)";
        Subgraph_RangeTicks.DrawStyle = DRAWSTYLE_IGNORE;
        Subgraph_RangeTicks.DrawZeros = false;

        Subgraph_PocRatio.Name = "Latest POC Location Ratio";
        Subgraph_PocRatio.DrawStyle = DRAWSTYLE_IGNORE;
        Subgraph_PocRatio.DrawZeros = false;

        Input_TpoStudyID.Name = "TPO Profile Chart Study ID";
        Input_TpoStudyID.SetStudyID(0);

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        Input_FilterRthProfilesOnly.Name = "Filter to RTH Profiles Only";
        Input_FilterRthProfilesOnly.SetYesNo(0);

        return;
    }

    const int arraySize = sc.ArraySize;
    if (arraySize <= 0)
        return;

    const int tpoStudyID = Input_TpoStudyID.GetStudyID();
    if (tpoStudyID <= 0)
        return;

    const int numProfiles = sc.GetNumStudyProfiles(tpoStudyID);
    if (numProfiles <= 0)
        return;

    const int rthStartSec = Input_RthStartTime.GetTime();
    const int rthEndSec = Input_RthEndTime.GetTime();
    const bool filterRthOnly = (Input_FilterRthProfilesOnly.GetYesNo() != 0);

    auto isWithinRth = [rthStartSec, rthEndSec](int timeSec) -> bool
    {
        if (rthStartSec <= rthEndSec)
            return (timeSec >= rthStartSec && timeSec <= rthEndSec);
        return (timeSec >= rthStartSec || timeSec <= rthEndSec);
    };

    bool foundLatest = false;
    n_ACSIL::s_StudyProfileInformation latestProfile;
    int latestBeginIndex = 0;
    int latestEndIndex = 0;

    // Read all profiles from the TPO Profile Chart study and validate bounds against sc.ArraySize.
    for (int profileIndex = 0; profileIndex < numProfiles; ++profileIndex)
    {
        n_ACSIL::s_StudyProfileInformation profileInfo;
        if (sc.GetStudyProfileInformation(tpoStudyID, profileIndex, profileInfo) == 0)
            continue;

        if (profileInfo.m_BeginIndex >= static_cast<uint32_t>(arraySize))
            continue;

        int beginIdx = static_cast<int>(profileInfo.m_BeginIndex);
        int endIdx = (profileInfo.m_EndIndex >= static_cast<uint32_t>(arraySize))
            ? (arraySize - 1)
            : static_cast<int>(profileInfo.m_EndIndex);

        if (beginIdx < 0 || endIdx < beginIdx)
            continue;

        if (filterRthOnly)
        {
            const int startSec = sc.BaseDateTimeIn[beginIdx].GetTimeInSeconds();
            const int endSec = sc.BaseDateTimeIn[endIdx].GetTimeInSeconds();
            if (!isWithinRth(startSec) && !isWithinRth(endSec))
                continue;
        }

        latestProfile = profileInfo;
        latestBeginIndex = beginIdx;
        latestEndIndex = endIdx;
        foundLatest = true;
    }

    if (!foundLatest)
        return;

    // Extract TPO profile values in double precision.
    const double tpoPoc = static_cast<double>(latestProfile.m_TPOPOCPrice);
    const double tpoVah = static_cast<double>(latestProfile.m_TPOValueAreaHigh);
    const double tpoVal = static_cast<double>(latestProfile.m_TPOValueAreaLow);
    const double profileHigh = static_cast<double>(latestProfile.m_HighestPrice);
    const double profileLow = static_cast<double>(latestProfile.m_LowestPrice);

    const double priceRange = (profileHigh > profileLow) ? (profileHigh - profileLow) : 0.0;
    const int64_t rangeInTicks = (priceRange > 0.0) ? sc.PriceValueToTicks(priceRange) : 0;

    double pocLocationRatio = 0.5;
    if (priceRange > 0.0)
    {
        const double rawRatio = (tpoPoc - profileLow) / priceRange;
        pocLocationRatio = (std::max)(0.0, (std::min)(1.0, rawRatio));
    }

    // Clear stale values outside the latest profile span on full recalculation or profile roll.
    const int clearStart = sc.IsFullRecalculation ? 0 : (std::max)(0, latestBeginIndex - 1);
    for (int i = clearStart; i < latestBeginIndex; ++i)
    {
        Subgraph_TpoPoc[i] = 0.0;
        Subgraph_TpoVah[i] = 0.0;
        Subgraph_TpoVal[i] = 0.0;
        Subgraph_RangeTicks[i] = 0.0;
        Subgraph_PocRatio[i] = 0.0;
    }

    for (int i = latestBeginIndex; i <= latestEndIndex; ++i)
    {
        Subgraph_TpoPoc[i] = tpoPoc;
        Subgraph_TpoVah[i] = tpoVah;
        Subgraph_TpoVal[i] = tpoVal;
        Subgraph_RangeTicks[i] = static_cast<double>(rangeInTicks);
        Subgraph_PocRatio[i] = pocLocationRatio;
    }

    for (int i = latestEndIndex + 1; i < arraySize; ++i)
    {
        Subgraph_TpoPoc[i] = 0.0;
        Subgraph_TpoVah[i] = 0.0;
        Subgraph_TpoVal[i] = 0.0;
        Subgraph_RangeTicks[i] = 0.0;
        Subgraph_PocRatio[i] = 0.0;
    }
}
