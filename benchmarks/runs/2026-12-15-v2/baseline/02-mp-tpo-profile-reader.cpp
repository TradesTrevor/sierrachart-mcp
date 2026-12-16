#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench02_MpTpoSummary")

SCSFExport scsf_Bench02MpTpoSummary(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_TpoPoc = sc.Subgraph[0];
    SCSubgraphRef Subgraph_TpoVah = sc.Subgraph[1];
    SCSubgraphRef Subgraph_TpoVal = sc.Subgraph[2];

    SCInputRef Input_TpoStudyId = sc.Input[0];
    SCInputRef Input_RthStartTime = sc.Input[1];
    SCInputRef Input_RthEndTime = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Market Profile / TPO Session Summary";
        sc.StudyDescription = "Reads TPO Profile Chart profiles, computes latest profile range in ticks and POC ratio, and plots TPO POC/VAH/VAL.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.CalculationPrecedence = LOW_PREC_LEVEL;

        Subgraph_TpoPoc.Name = "TPO POC";
        Subgraph_TpoPoc.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_TpoPoc.PrimaryColor = RGB(255, 215, 0);
        Subgraph_TpoPoc.LineWidth = 2;
        Subgraph_TpoPoc.DrawZeros = false;

        Subgraph_TpoVah.Name = "TPO VAH";
        Subgraph_TpoVah.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_TpoVah.PrimaryColor = RGB(0, 200, 120);
        Subgraph_TpoVah.LineWidth = 1;
        Subgraph_TpoVah.DrawZeros = false;

        Subgraph_TpoVal.Name = "TPO VAL";
        Subgraph_TpoVal.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_TpoVal.PrimaryColor = RGB(230, 80, 80);
        Subgraph_TpoVal.LineWidth = 1;
        Subgraph_TpoVal.DrawZeros = false;

        Input_TpoStudyId.Name = "TPO Profile Chart Study ID";
        Input_TpoStudyId.SetStudyID(0);

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(HMSToTime(9, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(HMSToTime(16, 0, 0));

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int tpoStudyId = Input_TpoStudyId.GetStudyID();
    if (tpoStudyId <= 0)
        return;

    const int rthStartSec = Input_RthStartTime.GetTime();
    const int rthEndSec = Input_RthEndTime.GetTime();

    const int numProfiles = sc.GetNumStudyProfiles(tpoStudyId);
    if (numProfiles <= 0)
        return;

    // Clear previous plots on full recalculation
    if (sc.IsFullRecalculation)
    {
        for (int i = 0; i < sc.ArraySize; ++i)
        {
            Subgraph_TpoPoc[i] = 0.0f;
            Subgraph_TpoVah[i] = 0.0f;
            Subgraph_TpoVal[i] = 0.0f;
        }
    }

    // Iterate all profiles, validating bar index bounds against sc.ArraySize
    bool foundLatestValid = false;
    bool foundLatestRth = false;
    n_ACSIL::s_StudyProfileInformation latestProfile;
    n_ACSIL::s_StudyProfileInformation latestRthProfile;
    int latestBeginIdx = 0;
    int latestEndIdx = 0;
    int latestRthBeginIdx = 0;
    int latestRthEndIdx = 0;

    for (int profileIdx = 0; profileIdx < numProfiles; ++profileIdx)
    {
        n_ACSIL::s_StudyProfileInformation profileInfo;
        if (!sc.GetStudyProfileInformation(tpoStudyId, profileIdx, profileInfo))
            continue;

        int beginIdx = profileInfo.m_BeginIndex;
        int endIdx = profileInfo.m_EndIndex;

        if (beginIdx < 0 || beginIdx >= sc.ArraySize)
            continue;
        if (endIdx < beginIdx)
            continue;
        if (endIdx >= sc.ArraySize)
            endIdx = sc.ArraySize - 1;

        foundLatestValid = true;
        latestProfile = profileInfo;
        latestBeginIdx = beginIdx;
        latestEndIdx = endIdx;

        // Check whether the profile overlaps the configured RTH time window
        bool overlapsRth = false;
        for (int b = beginIdx; b <= endIdx; ++b)
        {
            const int barSec = sc.BaseDateTimeIn[b].GetTimeInSeconds();
            if (rthStartSec <= rthEndSec)
            {
                if (barSec >= rthStartSec && barSec <= rthEndSec)
                {
                    overlapsRth = true;
                    break;
                }
            }
            else
            {
                if (barSec >= rthStartSec || barSec <= rthEndSec)
                {
                    overlapsRth = true;
                    break;
                }
            }
        }

        if (overlapsRth)
        {
            foundLatestRth = true;
            latestRthProfile = profileInfo;
            latestRthBeginIdx = beginIdx;
            latestRthEndIdx = endIdx;
        }
    }

    if (!foundLatestValid)
        return;

    const n_ACSIL::s_StudyProfileInformation& activeProfile = foundLatestRth ? latestRthProfile : latestProfile;
    const int activeBeginIdx = foundLatestRth ? latestRthBeginIdx : latestBeginIdx;
    const int activeEndIdx = foundLatestRth ? latestRthEndIdx : latestEndIdx;

    // Extract TPO POC, VAH, VAL in double precision
    const double tpoPoc = static_cast<double>(activeProfile.m_TPOPOCPrice);
    const double tpoVah = static_cast<double>(activeProfile.m_TPOValueAreaHigh);
    const double tpoVal = static_cast<double>(activeProfile.m_TPOValueAreaLow);

    // Compute exact double-precision profile high/low over validated bar bounds
    double profileHigh = static_cast<double>(sc.High[activeBeginIdx]);
    double profileLow = static_cast<double>(sc.Low[activeBeginIdx]);
    for (int b = activeBeginIdx + 1; b <= activeEndIdx; ++b)
    {
        const double h = static_cast<double>(sc.High[b]);
        const double l = static_cast<double>(sc.Low[b]);
        if (h > profileHigh)
            profileHigh = h;
        if (l < profileLow)
            profileLow = l;
    }

    const double profileRange = profileHigh - profileLow;
    const int rangeInTicks = (profileRange > 0.0) ? sc.PriceValueToTicks(profileRange) : 0;

    double pocLocationRatio = 0.5;
    if (profileRange > 0.0)
    {
        pocLocationRatio = (tpoPoc - profileLow) / profileRange;
        if (pocLocationRatio < 0.0)
            pocLocationRatio = 0.0;
        else if (pocLocationRatio > 1.0)
            pocLocationRatio = 1.0;
    }

    // Store latest computed metrics in persistent variables for inspection/downstream use
    sc.GetPersistentInt(0) = rangeInTicks;
    sc.GetPersistentDouble(0) = pocLocationRatio;
    sc.GetPersistentDouble(1) = tpoPoc;
    sc.GetPersistentDouble(2) = tpoVah;
    sc.GetPersistentDouble(3) = tpoVal;

    // Plot the latest profile's TPO POC, VAH, and VAL across its bar range
    for (int b = activeBeginIdx; b <= activeEndIdx; ++b)
    {
        Subgraph_TpoPoc[b] = static_cast<float>(tpoPoc);
        Subgraph_TpoVah[b] = static_cast<float>(tpoVah);
        Subgraph_TpoVal[b] = static_cast<float>(tpoVal);
    }
}
