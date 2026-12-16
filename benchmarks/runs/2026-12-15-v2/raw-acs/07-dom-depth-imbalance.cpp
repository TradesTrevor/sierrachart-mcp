#include "sierrachart.h"

SCDLLName("Bench07_DomImbalance")

SCSFExport scsf_Bench07DomImbalance(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Imbalance = sc.Subgraph[0];
    SCSubgraphRef Subgraph_ZeroLine  = sc.Subgraph[1];

    SCInputRef Input_DepthLevels = sc.Input[0];

    if (sc.SetDefaults)
    {
        sc.GraphName = "DOM Top-N Bid/Ask Depth Imbalance";
        sc.StudyDescription = "Computes percentage bid/ask order book imbalance across the top N DOM levels.";
        sc.GraphRegion = 1;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;
        sc.UsesMarketDepthData = 1;

        Subgraph_Imbalance.Name = "DOM Imbalance %";
        Subgraph_Imbalance.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Imbalance.PrimaryColor = RGB(0, 200, 255);
        Subgraph_Imbalance.LineWidth = 2;

        Subgraph_ZeroLine.Name = "Zero Reference";
        Subgraph_ZeroLine.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_ZeroLine.PrimaryColor = RGB(128, 128, 128);
        Subgraph_ZeroLine.LineStyle = LINESTYLE_DASH;
        Subgraph_ZeroLine.LineWidth = 1;

        Input_DepthLevels.Name = "Depth Levels (Top N)";
        Input_DepthLevels.SetInt(5);
        Input_DepthLevels.SetIntLimits(1, 20);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    int DepthLevels = Input_DepthLevels.GetInt();
    if (DepthLevels < 1)
        DepthLevels = 1;
    else if (DepthLevels > 20)
        DepthLevels = 20;

    // Populate zero reference line for newly updated bars
    for (int i = sc.UpdateStartIndex; i < sc.ArraySize; ++i)
    {
        Subgraph_ZeroLine[i] = 0.0;
    }

    // Sum bid depth quantity across top N available levels
    const int AvailableBidLevels = sc.GetBidMarketDepthNumberOfLevels();
    const int BidCount = (DepthLevels < AvailableBidLevels) ? DepthLevels : AvailableBidLevels;
    double BidSum = 0.0;

    for (int Level = 0; Level < BidCount; ++Level)
    {
        s_MarketDepthEntry BidEntry;
        if (sc.GetBidMarketDepthEntryAtLevel(BidEntry, Level) && !BidEntry.IsEmpty())
        {
            BidSum += BidEntry.Quantity;
        }
    }

    // Sum ask depth quantity across top N available levels
    const int AvailableAskLevels = sc.GetAskMarketDepthNumberOfLevels();
    const int AskCount = (DepthLevels < AvailableAskLevels) ? DepthLevels : AvailableAskLevels;
    double AskSum = 0.0;

    for (int Level = 0; Level < AskCount; ++Level)
    {
        s_MarketDepthEntry AskEntry;
        if (sc.GetAskMarketDepthEntryAtLevel(AskEntry, Level) && !AskEntry.IsEmpty())
        {
            AskSum += AskEntry.Quantity;
        }
    }

    // Guard against zero total depth
    const double TotalDepth = BidSum + AskSum;
    double ImbalancePct = 0.0;
    if (TotalDepth > 0.0)
    {
        ImbalancePct = 100.0 * (BidSum - AskSum) / TotalDepth;
    }

    Subgraph_Imbalance[sc.ArraySize - 1] = ImbalancePct;
}
