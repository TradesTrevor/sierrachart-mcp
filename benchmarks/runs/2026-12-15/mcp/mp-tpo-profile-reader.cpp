#include "sierrachart.h"
#include <algorithm>
#include <cstdint>

SCDLLName("Bench_MpTpoSummary")

SCSFExport scsf_BenchMpTpoSummary(SCStudyInterfaceRef sc)
{
	SCSubgraphRef Subgraph_TPOPOC = sc.Subgraph[0];
	SCSubgraphRef Subgraph_TPOVAH = sc.Subgraph[1];
	SCSubgraphRef Subgraph_TPOVAL = sc.Subgraph[2];

	SCInputRef Input_TpoStudyID = sc.Input[0];
	SCInputRef Input_RthStartTime = sc.Input[1];
	SCInputRef Input_RthEndTime = sc.Input[2];
	SCInputRef Input_FilterToRth = sc.Input[3];

	if (sc.SetDefaults)
	{
		sc.GraphName = "Market Profile TPO Session Summary";
		sc.StudyDescription = "Reads TPO Profile study POC, VAH, VAL and computes tick range and POC position ratio.";
		sc.GraphRegion = 0;
		sc.AutoLoop = 0;
		sc.CalculationPrecedence = LOW_PREC_LEVEL;

		Subgraph_TPOPOC.Name = "TPO POC";
		Subgraph_TPOPOC.DrawStyle = DRAWSTYLE_DASH;
		Subgraph_TPOPOC.PrimaryColor = RGB(255, 200, 40);
		Subgraph_TPOPOC.LineWidth = 2;
		Subgraph_TPOPOC.DrawZeros = false;

		Subgraph_TPOVAH.Name = "TPO VAH";
		Subgraph_TPOVAH.DrawStyle = DRAWSTYLE_LINE;
		Subgraph_TPOVAH.PrimaryColor = RGB(90, 190, 255);
		Subgraph_TPOVAH.LineWidth = 1;
		Subgraph_TPOVAH.DrawZeros = false;

		Subgraph_TPOVAL.Name = "TPO VAL";
		Subgraph_TPOVAL.DrawStyle = DRAWSTYLE_LINE;
		Subgraph_TPOVAL.PrimaryColor = RGB(90, 190, 255);
		Subgraph_TPOVAL.LineWidth = 1;
		Subgraph_TPOVAL.DrawZeros = false;

		Input_TpoStudyID.Name = "TPO Profile Chart Study";
		Input_TpoStudyID.SetStudyID(1);

		Input_RthStartTime.Name = "RTH Session Start Time";
		Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

		Input_RthEndTime.Name = "RTH Session End Time";
		Input_RthEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

		Input_FilterToRth.Name = "Prefer RTH Profiles Only";
		Input_FilterToRth.SetYesNo(0);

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

	const int RthStartSec = Input_RthStartTime.GetTime();
	const int RthEndSec = Input_RthEndTime.GetTime();
	const bool PreferRth = (Input_FilterToRth.GetYesNo() != 0);

	n_ACSIL::s_StudyProfileInformation SelectedProfile;
	bool HasValidProfile = false;

	for (int ProfileIndex = NumProfiles - 1; ProfileIndex >= 0; --ProfileIndex)
	{
		n_ACSIL::s_StudyProfileInformation Info;
		if (sc.GetStudyProfileInformation(TpoStudyID, ProfileIndex, Info) == 0)
			continue;

		const int ProfileStartSec = Info.m_StartDateTime.GetTimeInSeconds();
		const bool InRthWindow = (RthStartSec <= RthEndSec)
			? (ProfileStartSec >= RthStartSec && ProfileStartSec <= RthEndSec)
			: (ProfileStartSec >= RthStartSec || ProfileStartSec <= RthEndSec);

		if (PreferRth && !InRthWindow)
			continue;

		SelectedProfile = Info;
		HasValidProfile = true;
		break;
	}

	if (!HasValidProfile)
	{
		if (sc.GetStudyProfileInformation(TpoStudyID, NumProfiles - 1, SelectedProfile) == 0)
			return;
	}

	const uint32_t ArraySizeU32 = static_cast<uint32_t>(sc.ArraySize);
	if (SelectedProfile.m_BeginIndex >= ArraySizeU32)
		return;

	const uint32_t SafeBeginU32 = SelectedProfile.m_BeginIndex;
	const uint32_t SafeEndU32 = (std::min)(SelectedProfile.m_EndIndex, ArraySizeU32 - 1U);
	if (SafeBeginU32 > SafeEndU32)
		return;

	const double TpoPoc = static_cast<double>(SelectedProfile.m_TPOPOCPrice);
	const double TpoVah = static_cast<double>(SelectedProfile.m_TPOValueAreaHigh);
	const double TpoVal = static_cast<double>(SelectedProfile.m_TPOValueAreaLow);
	const double ProfileHigh = static_cast<double>(SelectedProfile.m_HighestPrice);
	const double ProfileLow = static_cast<double>(SelectedProfile.m_LowestPrice);

	const int64_t HighTicks = sc.PriceValueToTicks(ProfileHigh);
	const int64_t LowTicks = sc.PriceValueToTicks(ProfileLow);
	const int64_t PocTicks = sc.PriceValueToTicks(TpoPoc);
	const int64_t RangeTicks = HighTicks - LowTicks;

	double PocPositionRatio = 0.5;
	if (RangeTicks > 0)
	{
		const double RawRatio = static_cast<double>(PocTicks - LowTicks) / static_cast<double>(RangeTicks);
		PocPositionRatio = (std::max)(0.0, (std::min)(1.0, RawRatio));
	}

	sc.GetPersistentDouble(1) = static_cast<double>(RangeTicks);
	sc.GetPersistentDouble(2) = PocPositionRatio;

	const int BeginIdx = static_cast<int>(SafeBeginU32);
	const int EndIdx = static_cast<int>(SafeEndU32);

	for (int i = BeginIdx; i <= EndIdx; ++i)
	{
		Subgraph_TPOPOC[i] = static_cast<t_ChartArrayDataType>(TpoPoc);
		Subgraph_TPOVAH[i] = static_cast<t_ChartArrayDataType>(TpoVah);
		Subgraph_TPOVAL[i] = static_cast<t_ChartArrayDataType>(TpoVal);
	}
}
