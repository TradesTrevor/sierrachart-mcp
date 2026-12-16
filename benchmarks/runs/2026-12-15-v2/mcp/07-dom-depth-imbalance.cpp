#include "sierrachart.h"

SCDLLName("Bench07_DomImbalance")

SCSFExport scsf_Bench07DomImbalance(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_ImbalancePct = sc.Subgraph[0];
    SCSubgraphRef Subgraph_ZeroLine     = sc.Subgraph[1];

    SCInputRef Input_DepthLevels = sc.Input[0];

    if (sc.SetDefaults)
    {
        sc.GraphName          = "Bench07 DOM Depth Imbalance";
        sc.StudyDescription   = "Computes top-N bid/ask DOM depth imbalance percentage.";
        sc.AutoLoop           = 0;
        sc.GraphRegion        = 1;
        sc.ValueFormat        = 2;
        sc.UsesMarketDepthData = 1;

        Subgraph_ImbalancePct.Name         = "DOM Imbalance (%)";
        Subgraph_ImbalancePct.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_ImbalancePct.PrimaryColor = RGB(0, 200, 255);
        Subgraph_ImbalancePct.LineWidth    = 2;
        Subgraph_ImbalancePct.DrawZeros    = true;

        Subgraph_ZeroLine.Name         = "Zero Reference";
        Subgraph_ZeroLine.DrawStyle    = DRAWSTYLE_DASH;
        Subgraph_ZeroLine.PrimaryColor = RGB(140, 140, 140);
        Subgraph_ZeroLine.LineWidth    = 1;
        Subgraph_ZeroLine.DrawZeros    = true;

        Input_DepthLevels.Name = "Depth Levels";
        Input_DepthLevels.SetInt(5);
        Input_DepthLevels.SetIntLimits(1, 20);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    int StartIndex = sc.UpdateStartIndex;
    if (StartIndex < 0)
        StartIndex = 0;

    for (int BarIndex = StartIndex; BarIndex < sc.ArraySize; ++BarIndex)
    {
        Subgraph_ZeroLine[BarIndex] = 0.0;
    }

    int RequestedLevels = Input_DepthLevels.GetInt();
    if (RequestedLevels < 1)
        RequestedLevels = 1;
    else if (RequestedLevels > 20)
        RequestedLevels = 20;

    const int AvailableBidLevels = sc.GetBidMarketDepthNumberOfLevels();
    const int AvailableAskLevels = sc.GetAskMarketDepthNumberOfLevels();

    const int BidLevelsToRead = (RequestedLevels < AvailableBidLevels) ? RequestedLevels : AvailableBidLevels;
    const int AskLevelsToRead = (RequestedLevels < AvailableAskLevels) ? RequestedLevels : AvailableAskLevels;

    double BidSum = 0.0;
    for (int Level = 0; Level < BidLevelsToRead; ++Level)
    {
        s_MarketDepthEntry DepthEntry;
        if (sc.GetBidMarketDepthEntryAtLevel(DepthEntry, Level) != 0)
        {
            BidSum += static_cast<double>(DepthEntry.Quantity);
        }
    }

    double AskSum = 0.0;
    for (int Level = 0; Level < AskLevelsToRead; ++Level)
    {
        s_MarketDepthEntry DepthEntry;
        if (sc.GetAskMarketDepthEntryAtLevel(DepthEntry, Level) != 0)
        {
            AskSum += static_cast<double>(DepthEntry.Quantity);
        }
    }

    const double TotalDepth = BidSum + AskSum;
    double ImbalancePct = 0.0;
    if (TotalDepth > 0.0)
    {
        ImbalancePct = 100.0 * (BidSum - AskSum) / TotalDepth;
    }

    Subgraph_ImbalancePct[sc.ArraySize - 1] = ImbalancePct;
}
