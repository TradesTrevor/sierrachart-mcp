#include "sierrachart.h"

SCDLLName("Bench09_VapBarPoc")

SCSFExport scsf_Bench09VapBarPoc(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_BarPoc   = sc.Subgraph[0];
    SCSubgraphRef Subgraph_PocDelta = sc.Subgraph[1];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bar VAP POC & Max-Level Delta";
        sc.StudyDescription = "Finds each bar's Volume-at-Price Point of Control and computes AskVolume - BidVolume delta at that price level.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 1;
        sc.MaintainVolumeAtPriceData = 1;

        Subgraph_BarPoc.Name = "Bar POC Price";
        Subgraph_BarPoc.DrawStyle = DRAWSTYLE_POINT;
        Subgraph_BarPoc.PrimaryColor = RGB(255, 215, 0);
        Subgraph_BarPoc.LineWidth = 4;
        Subgraph_BarPoc.DrawZeros = false;

        Subgraph_PocDelta.Name = "POC Delta (Ask - Bid)";
        Subgraph_PocDelta.DrawStyle = DRAWSTYLE_IGNORE;
        Subgraph_PocDelta.PrimaryColor = RGB(0, 200, 255);
        Subgraph_PocDelta.DrawZeros = true;

        return;
    }

    if (sc.VolumeAtPriceForBars == nullptr || sc.TickSize <= 0.0 || sc.Index < 0)
        return;

    const unsigned int BarIndex = static_cast<unsigned int>(sc.Index);
    const unsigned int VapCount = sc.VolumeAtPriceForBars->GetSizeAtBarIndex(BarIndex);

    if (VapCount == 0)
    {
        Subgraph_BarPoc[sc.Index] = 0.0;
        Subgraph_PocDelta[sc.Index] = 0.0;
        return;
    }

    bool FoundPoc = false;
    double MaxVolume = -1.0;
    int PocPriceInTicks = 0;
    double PocDelta = 0.0;

    for (unsigned int VapIdx = 0; VapIdx < VapCount; ++VapIdx)
    {
        const s_VolumeAtPriceV2* p_VAP = nullptr;
        if (!sc.VolumeAtPriceForBars->GetVAPElementAtIndex(BarIndex, static_cast<int>(VapIdx), &p_VAP) || p_VAP == nullptr)
            continue;

        if (!FoundPoc || p_VAP->Volume > MaxVolume)
        {
            FoundPoc = true;
            MaxVolume = p_VAP->Volume;
            PocPriceInTicks = p_VAP->PriceInTicks;
            PocDelta = p_VAP->AskVolume - p_VAP->BidVolume;
        }
    }

    if (FoundPoc)
    {
        const double PocPrice = static_cast<double>(PocPriceInTicks) * sc.TickSize;
        Subgraph_BarPoc[sc.Index] = PocPrice;
        Subgraph_PocDelta[sc.Index] = PocDelta;
    }
    else
    {
        Subgraph_BarPoc[sc.Index] = 0.0;
        Subgraph_PocDelta[sc.Index] = 0.0;
    }
}
