#include "sierrachart.h"

SCDLLName("Bench07_DomImbalance")

SCSFExport scsf_Bench07DomImbalance(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Imbalance = sc.Subgraph[0];
    SCSubgraphRef Subgraph_ZeroLine  = sc.Subgraph[1];

    SCInputRef Input_DepthLevels = sc.Input[0];

    if (sc.SetDefaults)
    {
        sc.GraphName           = "DOM Top-N Bid/Ask Depth Imbalance";
        sc.GraphRegion         = 1;
        sc.AutoLoop            = 0;
        sc.UsesMarketDepthData = 1;
        sc.UpdateAlways        = 1;

        Subgraph_Imbalance.Name         = "DOM Imbalance %";
        Subgraph_Imbalance.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_Imbalance.PrimaryColor = RGB(0, 190, 255);
        Subgraph_Imbalance.LineWidth    = 2;

        Subgraph_ZeroLine.Name         = "Zero Line";
        Subgraph_ZeroLine.DrawStyle    = DRAWSTYLE_DASH;
        Subgraph_ZeroLine.PrimaryColor = RGB(128, 128, 128);
        Subgraph_ZeroLine.LineWidth    = 1;

        Input_DepthLevels.Name = "Depth Levels";
        Input_DepthLevels.SetInt(5);
        Input_DepthLevels.SetIntLimits(1, 20);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    int startIdx = sc.UpdateStartIndex;
    if (startIdx < 0)
        startIdx = 0;

    for (int i = startIdx; i < sc.ArraySize; ++i)
    {
        Subgraph_ZeroLine[i] = 0.0f;
        if (sc.IsFullRecalculation)
            Subgraph_Imbalance[i] = 0.0f;
    }

    int requestedLevels = Input_DepthLevels.GetInt();
    if (requestedLevels < 1)
        requestedLevels = 1;
    else if (requestedLevels > 20)
        requestedLevels = 20;

    const int availableBidLevels = sc.GetBidMarketDepthNumberOfLevels();
    const int availableAskLevels = sc.GetAskMarketDepthNumberOfLevels();

    const int bidLevelsToRead = (requestedLevels < availableBidLevels) ? requestedLevels : availableBidLevels;
    const int askLevelsToRead = (requestedLevels < availableAskLevels) ? requestedLevels : availableAskLevels;

    double bidSum = 0.0;
    for (int level = 0; level < bidLevelsToRead; ++level)
    {
        s_MarketDepthEntry bidEntry;
        if (sc.GetBidMarketDepthEntryAtLevel(bidEntry, level))
        {
            if (bidEntry.Quantity > 0)
                bidSum += static_cast<double>(bidEntry.Quantity);
        }
    }

    double askSum = 0.0;
    for (int level = 0; level < askLevelsToRead; ++level)
    {
        s_MarketDepthEntry askEntry;
        if (sc.GetAskMarketDepthEntryAtLevel(askEntry, level))
        {
            if (askEntry.Quantity > 0)
                askSum += static_cast<double>(askEntry.Quantity);
        }
    }

    const double totalDepth = bidSum + askSum;
    double imbalancePct = 0.0;
    if (totalDepth > 0.0)
    {
        imbalancePct = 100.0 * (bidSum - askSum) / totalDepth;
    }

    Subgraph_Imbalance[sc.ArraySize - 1] = static_cast<float>(imbalancePct);
}
