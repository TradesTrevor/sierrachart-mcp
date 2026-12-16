#include "sierrachart.h"

SCDLLName("Bench09_VapBarPoc")

SCSFExport scsf_Bench09VapBarPoc(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_BarPoc   = sc.Subgraph[0];
    SCSubgraphRef Subgraph_PocDelta = sc.Subgraph[1];

    if (sc.SetDefaults)
    {
        sc.GraphName                 = "Bar VAP POC & Max-Level Delta";
        sc.GraphRegion               = 0;
        sc.AutoLoop                  = 0;
        sc.MaintainVolumeAtPriceData = 1;

        Subgraph_BarPoc.Name         = "Bar POC Price";
        Subgraph_BarPoc.DrawStyle    = DRAWSTYLE_DASH;
        Subgraph_BarPoc.PrimaryColor = RGB(255, 200, 0);
        Subgraph_BarPoc.LineWidth    = 3;
        Subgraph_BarPoc.DrawZeros    = false;

        Subgraph_PocDelta.Name         = "Bar POC Delta";
        Subgraph_PocDelta.DrawStyle    = DRAWSTYLE_IGNORE;
        Subgraph_PocDelta.PrimaryColor = RGB(0, 210, 140);
        Subgraph_PocDelta.LineWidth    = 1;

        return;
    }

    if (sc.ArraySize <= 0 || sc.TickSize <= 0.0 || sc.VolumeAtPriceForBars == nullptr)
        return;

    int startIdx = sc.UpdateStartIndex;
    if (startIdx < 0)
        startIdx = 0;

    for (int barIndex = startIdx; barIndex < sc.ArraySize; ++barIndex)
    {
        const int numElements = static_cast<int>(sc.VolumeAtPriceForBars->GetSizeAtBarIndex(barIndex));
        if (numElements <= 0)
        {
            Subgraph_BarPoc[barIndex]   = 0.0f;
            Subgraph_PocDelta[barIndex] = 0.0f;
            continue;
        }

        bool foundPoc = false;
        unsigned int maxVolume = 0;
        int pocPriceInTicks = 0;
        unsigned int pocAskVolume = 0;
        unsigned int pocBidVolume = 0;

        const s_VolumeAtPriceV2* p_VolumeAtPrice = nullptr;

        for (int vapIdx = 0; vapIdx < numElements; ++vapIdx)
        {
            if (!sc.VolumeAtPriceForBars->GetVAPElementAtIndex(barIndex, vapIdx, &p_VolumeAtPrice))
                continue;

            if (p_VolumeAtPrice == nullptr)
                continue;

            if (!foundPoc || p_VolumeAtPrice->Volume > maxVolume)
            {
                foundPoc        = true;
                maxVolume       = p_VolumeAtPrice->Volume;
                pocPriceInTicks = p_VolumeAtPrice->PriceInTicks;
                pocAskVolume    = p_VolumeAtPrice->AskVolume;
                pocBidVolume    = p_VolumeAtPrice->BidVolume;
            }
        }

        if (foundPoc)
        {
            const double pocPrice = static_cast<double>(pocPriceInTicks) * sc.TickSize;
            const double pocDelta = static_cast<double>(pocAskVolume) - static_cast<double>(pocBidVolume);

            Subgraph_BarPoc[barIndex]   = static_cast<float>(pocPrice);
            Subgraph_PocDelta[barIndex] = static_cast<float>(pocDelta);
        }
        else
        {
            Subgraph_BarPoc[barIndex]   = 0.0f;
            Subgraph_PocDelta[barIndex] = 0.0f;
        }
    }
}
