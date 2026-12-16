#include "sierrachart.h"

SCDLLName("Bench06_BracketEntry")

SCSFExport scsf_Bench06BracketEntry(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Ema       = sc.Subgraph[0];
    SCSubgraphRef Subgraph_BuySignal = sc.Subgraph[1];

    SCInputRef Input_EmaLength      = sc.Input[0];
    SCInputRef Input_OrderQty       = sc.Input[1];
    SCInputRef Input_TargetTicks    = sc.Input[2];
    SCInputRef Input_StopTicks      = sc.Input[3];
    SCInputRef Input_SessionStart   = sc.Input[4];
    SCInputRef Input_SessionEnd     = sc.Input[5];
    SCInputRef Input_SendLiveOrders = sc.Input[6];

    if (sc.SetDefaults)
    {
        sc.GraphName        = "Session-Gated Automated Bracket Entry";
        sc.GraphRegion      = 0;
        sc.AutoLoop         = 0;
        sc.FreeDLL          = 0;

        // Automated trading safety configuration
        sc.AllowMultipleEntriesInSameDirection            = false;
        sc.MaximumPositionAllowed                         = 1;
        sc.SupportReversals                               = false;
        sc.SendOrdersToTradeService                       = false;
        sc.AllowOppositeEntryWithOpposingPositionOrOrders = false;
        sc.SupportAttachedOrdersForTrading                = true;
        sc.CancelAllOrdersOnEntriesAndReversals           = true;
        sc.AllowEntryWithWorkingOrders                    = false;
        sc.CancelAllWorkingOrdersOnExit                   = true;
        sc.AllowOnlyOneTradePerBar                        = true;
        sc.MaintainTradeStatisticsAndTradesData           = true;

        Subgraph_Ema.Name         = "EMA 20";
        Subgraph_Ema.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_Ema.PrimaryColor = RGB(0, 180, 255);
        Subgraph_Ema.LineWidth    = 2;

        Subgraph_BuySignal.Name         = "Buy Entry Signal";
        Subgraph_BuySignal.DrawStyle    = DRAWSTYLE_ARROWUP;
        Subgraph_BuySignal.PrimaryColor = RGB(0, 220, 100);
        Subgraph_BuySignal.LineWidth    = 3;
        Subgraph_BuySignal.DrawZeros    = false;

        Input_EmaLength.Name = "EMA Length";
        Input_EmaLength.SetInt(20);
        Input_EmaLength.SetIntLimits(1, 500);

        Input_OrderQty.Name = "Order Quantity";
        Input_OrderQty.SetInt(1);
        Input_OrderQty.SetIntLimits(1, 1000);

        Input_TargetTicks.Name = "Take Profit Offset (Ticks)";
        Input_TargetTicks.SetInt(16);
        Input_TargetTicks.SetIntLimits(1, 10000);

        Input_StopTicks.Name = "Stop Loss Offset (Ticks)";
        Input_StopTicks.SetInt(8);
        Input_StopTicks.SetIntLimits(1, 10000);

        Input_SessionStart.Name = "Entry Window Start (HH:MM:SS)";
        Input_SessionStart.SetTime(HMSToTime(9, 35, 0));

        Input_SessionEnd.Name = "Entry Window End (HH:MM:SS)";
        Input_SessionEnd.SetTime(HMSToTime(15, 30, 0));

        Input_SendLiveOrders.Name = "Send Orders to Trade Service (Live)";
        Input_SendLiveOrders.SetYesNo(0);

        return;
    }

    const int emaLength   = Input_EmaLength.GetInt();
    const int orderQty    = Input_OrderQty.GetInt();
    const int targetTicks = Input_TargetTicks.GetInt();
    const int stopTicks   = Input_StopTicks.GetInt();
    const int startTime   = Input_SessionStart.GetTime();
    const int endTime     = Input_SessionEnd.GetTime();

    sc.SendOrdersToTradeService = (Input_SendLiveOrders.GetYesNo() != 0);
    sc.MaximumPositionAllowed   = orderQty;

    if (sc.ArraySize <= 0 || sc.TickSize <= 0.0)
        return;

    int& lastSubmittedBarIndex = sc.GetPersistentInt(1);
    if (sc.IsFullRecalculation || sc.UpdateStartIndex == 0)
    {
        lastSubmittedBarIndex = -1;
    }

    // Compute EMA in double precision over updated bars
    const double alpha = 2.0 / (static_cast<double>(emaLength) + 1.0);
    int startIdx = sc.UpdateStartIndex;
    if (startIdx < 0)
        startIdx = 0;

    for (int i = startIdx; i < sc.ArraySize; ++i)
    {
        if (i == 0)
        {
            Subgraph_Ema[i] = sc.Close[i];
        }
        else
        {
            const double prevEma = static_cast<double>(Subgraph_Ema[i - 1]);
            const double closePx = static_cast<double>(sc.Close[i]);
            Subgraph_Ema[i] = static_cast<float>(alpha * closePx + (1.0 - alpha) * prevEma);
        }

        if (sc.IsFullRecalculation)
            Subgraph_BuySignal[i] = 0.0f;
    }

    // Never submit orders during full recalculation or historical download
    if (sc.IsFullRecalculation || sc.DownloadingHistoricalData)
        return;

    // Evaluate signal on the most recently completed bar (ArraySize - 2)
    if (sc.ArraySize < 3)
        return;

    const int completedIdx = sc.ArraySize - 2;
    if (completedIdx < emaLength || completedIdx < 1)
        return;

    if (lastSubmittedBarIndex == completedIdx)
        return;

    // Gate entries to configured session window (default 09:35:00 - 15:30:00)
    const int barTimeSec = sc.BaseDateTimeIn[completedIdx].GetTimeInSeconds();
    bool inSessionWindow = false;
    if (startTime <= endTime)
        inSessionWindow = (barTimeSec >= startTime && barTimeSec <= endTime);
    else
        inSessionWindow = (barTimeSec >= startTime || barTimeSec <= endTime);

    if (!inSessionWindow)
        return;

    // Check Close crossing above EMA on completed bar
    const double prevClose = static_cast<double>(sc.Close[completedIdx - 1]);
    const double prevEma   = static_cast<double>(Subgraph_Ema[completedIdx - 1]);
    const double currClose = static_cast<double>(sc.Close[completedIdx]);
    const double currEma   = static_cast<double>(Subgraph_Ema[completedIdx]);

    const bool crossedAboveEma = (prevClose <= prevEma) && (currClose > currEma);
    if (!crossedAboveEma)
        return;

    // Check current open position and working orders
    s_SCPositionData positionData;
    sc.GetTradePosition(positionData);
    if (positionData.PositionQuantity != 0 || positionData.WorkingOrdersExist)
        return;

    // Submit market buy entry with attached stop-loss and take-profit offsets
    s_SCNewOrder newOrder;
    newOrder.OrderQuantity            = orderQty;
    newOrder.OrderType                = SCT_ORDERTYPE_MARKET;
    newOrder.TimeInForce              = SCT_TIF_DAY;
    newOrder.AttachedOrderTarget1Type = SCT_ORDERTYPE_LIMIT;
    newOrder.AttachedOrderStop1Type   = SCT_ORDERTYPE_STOP;
    newOrder.Target1Offset            = static_cast<double>(targetTicks) * sc.TickSize;
    newOrder.Stop1Offset              = static_cast<double>(stopTicks) * sc.TickSize;

    const int orderResult = static_cast<int>(sc.BuyEntry(newOrder));
    if (orderResult > 0)
    {
        lastSubmittedBarIndex = completedIdx;
        Subgraph_BuySignal[completedIdx] = sc.Low[completedIdx] - static_cast<float>(2.0 * sc.TickSize);
    }
}
