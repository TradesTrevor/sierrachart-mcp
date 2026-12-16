#include "sierrachart.h"

SCDLLName("Bench09_VapBarPoc")

SCSFExport scsf_Bench09VapBarPoc(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_BarPoc   = sc.Subgraph[0];
    SCSubgraphRef Subgraph_PocDelta = sc.Subgraph[1];

    if (sc.SetDefaults)
    {
        sc.GraphName                 = "Bench09 Bar VAP POC and Delta";
        sc.StudyDescription          = "Computes each bar's Volume-at-Price Point of Control (POC) price and POC delta (AskVolume - BidVolume).";
        sc.AutoLoop                  = 1;
        sc.GraphRegion               = 0;
        sc.ValueFormat               = VALUEFORMAT_INHERITED;
        sc.MaintainVolumeAtPriceData = 1;

        Subgraph_BarPoc.Name         = "Bar VAP POC";
        Subgraph_BarPoc.DrawStyle    = DRAWSTYLE_DASH;
        Subgraph_BarPoc.PrimaryColor = RGB(255, 215, 0);
        Subgraph_BarPoc.LineWidth    = 3;
        Subgraph_BarPoc.DrawZeros    = false;

        Subgraph_PocDelta.Name         = "POC Level Delta";
        Subgraph_PocDelta.DrawStyle    = DRAWSTYLE_HIDDEN;
        Subgraph_PocDelta.PrimaryColor = RGB(0, 200, 255);
        Subgraph_PocDelta.LineWidth    = 1;
        Subgraph_PocDelta.DrawZeros    = true;

        return;
    }

    if (sc.VolumeAtPriceForBars == nullptr || sc.TickSize <= 0.0)
        return;

    const unsigned int BarIndex = static_cast<unsigned int>(sc.Index);
    if (sc.VolumeAtPriceForBars->GetNumberOfBars() <= BarIndex)
        return;

    const unsigned int VapElementCount = sc.VolumeAtPriceForBars->GetSizeAtBarIndex(BarIndex);
    if (VapElementCount == 0)
    {
        Subgraph_BarPoc[sc.Index]   = 0.0;
        Subgraph_PocDelta[sc.Index] = 0.0;
        return;
    }

    const s_VolumeAtPriceV2* p_Vap = nullptr;
    double BestVolume      = -1.0;
    int    BestPriceTicks  = 0;
    double BestPocDelta    = 0.0;

    for (unsigned int ElementIdx = 0; ElementIdx < VapElementCount; ++ElementIdx)
    {
        if (!sc.VolumeAtPriceForBars->GetVAPElementAtIndex(BarIndex, static_cast<int>(ElementIdx), &p_Vap) || p_Vap == nullptr)
            break;

        const double LevelVolume = p_Vap->Volume;
        if (LevelVolume > BestVolume)
        {
            BestVolume     = LevelVolume;
            BestPriceTicks = p_Vap->PriceInTicks;
            BestPocDelta   = p_Vap->AskVolume - p_Vap->BidVolume;
        }
    }

    if (BestVolume > 0.0)
    {
        const double PocPrice       = static_cast<double>(BestPriceTicks) * sc.TickSize;
        Subgraph_BarPoc[sc.Index]   = PocPrice;
        Subgraph_PocDelta[sc.Index] = BestPocDelta;
    }
    else
    {
        Subgraph_BarPoc[sc.Index]   = 0.0;
        Subgraph_PocDelta[sc.Index] = 0.0;
    }
}
