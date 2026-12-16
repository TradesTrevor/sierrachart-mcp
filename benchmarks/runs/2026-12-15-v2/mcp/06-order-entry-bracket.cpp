#include "sierrachart.h"

SCDLLName("Bench06_BracketEntry")

SCSFExport scsf_Bench06BracketEntry(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Ema       = sc.Subgraph[0];
    SCSubgraphRef Subgraph_BuySignal = sc.Subgraph[1];

    SCInputRef Input_EmaLength      = sc.Input[0];
    SCInputRef Input_OrderQuantity  = sc.Input[1];
    SCInputRef Input_TargetTicks    = sc.Input[2];
    SCInputRef Input_StopTicks      = sc.Input[3];
    SCInputRef Input_SessionStart   = sc.Input[4];
    SCInputRef Input_SessionEnd     = sc.Input[5];
    SCInputRef Input_SendLiveOrders = sc.Input[6];

    if (sc.SetDefaults)
    {
        sc.GraphName        = "Bench06 Session-Gated Bracket Entry";
        sc.StudyDescription = "Session-gated automated long bracket entry on Close crossing above 20-EMA.";
        sc.AutoLoop         = 1;
        sc.GraphRegion      = 0;
        sc.ValueFormat      = VALUEFORMAT_INHERITED;

        // Order and position safety configuration
        sc.AllowMultipleEntriesInSameDirection         = 0;
        sc.MaximumPositionAllowed                      = 1.0;
        sc.SupportReversals                            = 0;
        sc.SendOrdersToTradeService                    = 0; // Sim by default; controlled by input
        sc.AllowOppositeEntryWithOpposingPositionOrOrders = 0;
        sc.SupportAttachedOrdersForTrading             = 1;
        sc.CancelAllOrdersOnEntriesAndReversals        = 1;
        sc.AllowEntryWithWorkingOrders                 = 0;
        sc.CancelAllWorkingOrdersOnExit                = 1;
        sc.AllowOnlyOneTradePerBar                     = 1;
        sc.MaintainTradeStatisticsAndTradesData        = 1;

        Subgraph_Ema.Name         = "EMA 20";
        Subgraph_Ema.DrawStyle    = DRAWSTYLE_LINE;
        Subgraph_Ema.PrimaryColor = RGB(0, 180, 255);
        Subgraph_Ema.LineWidth    = 2;
        Subgraph_Ema.DrawZeros    = false;

        Subgraph_BuySignal.Name         = "Buy Entry Signal";
        Subgraph_BuySignal.DrawStyle    = DRAWSTYLE_ARROW_UP;
        Subgraph_BuySignal.PrimaryColor = RGB(0, 220, 100);
        Subgraph_BuySignal.LineWidth    = 3;
        Subgraph_BuySignal.DrawZeros    = false;

        Input_EmaLength.Name = "EMA Length";
        Input_EmaLength.SetInt(20);
        Input_EmaLength.SetIntLimits(2, 500);

        Input_OrderQuantity.Name = "Order Quantity";
        Input_OrderQuantity.SetInt(1);
        Input_OrderQuantity.SetIntLimits(1, 1000);

        Input_TargetTicks.Name = "Take Profit Offset (Ticks)";
        Input_TargetTicks.SetInt(16);
        Input_TargetTicks.SetIntLimits(1, 10000);

        Input_StopTicks.Name = "Stop Loss Offset (Ticks)";
        Input_StopTicks.SetInt(8);
        Input_StopTicks.SetIntLimits(1, 10000);

        Input_SessionStart.Name = "Entry Window Start Time";
        Input_SessionStart.SetTime(SCDateTime::HMSToTime(9, 35, 0));

        Input_SessionEnd.Name = "Entry Window End Time";
        Input_SessionEnd.SetTime(SCDateTime::HMSToTime(15, 30, 0));

        Input_SendLiveOrders.Name = "Send Orders To Trade Service (Live)";
        Input_SendLiveOrders.SetYesNo(0);

        return;
    }

    const int EmaLength = Input_EmaLength.GetInt();
    const int OrderQty  = Input_OrderQuantity.GetInt();

    sc.SendOrdersToTradeService = Input_SendLiveOrders.GetYesNo() ? 1 : 0;
    sc.MaximumPositionAllowed   = static_cast<double>(OrderQty);

    // Always compute the EMA across all bars
    sc.ExponentialMovAvg(sc.Close, Subgraph_Ema, sc.Index, EmaLength);

    // Never submit orders during full recalculation or historical replay backfill
    if (sc.IsFullRecalculation || sc.DownloadingHistoricalData)
        return;

    // Require sufficient warmup bars and valid tick size
    if (sc.Index < EmaLength || sc.Index < 1 || sc.TickSize <= 0.0)
        return;

    // Evaluate only when the bar being processed has closed
    if (sc.GetBarHasClosedStatus() != BHCS_BAR_HAS_CLOSED)
        return;

    // Only act on the most recently closed bar in live/replay execution
    if (sc.Index < sc.ArraySize - 2)
        return;

    // Prevent duplicate order submission on the same closed bar
    int& r_LastOrderBarIndex = sc.GetPersistentInt(1);
    if (r_LastOrderBarIndex == sc.Index)
        return;

    // Gate entries to configured session window (default 09:35:00 - 15:30:00)
    const int BarTimeSec   = sc.BaseDateTimeIn[sc.Index].GetTimeInSeconds();
    const int StartTimeSec = Input_SessionStart.GetTime();
    const int EndTimeSec   = Input_SessionEnd.GetTime();

    if (BarTimeSec < StartTimeSec || BarTimeSec > EndTimeSec)
        return;

    // Verify we are flat with no working orders
    s_SCPositionData PositionData;
    sc.GetTradePosition(PositionData);
    if (PositionData.PositionQuantity != 0.0 || PositionData.PositionQuantityWithAllWorkingOrders != 0.0)
        return;

    // Trigger long entry when Close crosses above the 20-period EMA
    const double PrevClose = sc.Close[sc.Index - 1];
    const double CurrClose = sc.Close[sc.Index];
    const double PrevEma   = Subgraph_Ema[sc.Index - 1];
    const double CurrEma   = Subgraph_Ema[sc.Index];

    const bool CrossedAbove = (PrevClose <= PrevEma) && (CurrClose > CurrEma);
    if (!CrossedAbove)
        return;

    const double TargetOffset = static_cast<double>(Input_TargetTicks.GetInt()) * sc.TickSize;
    const double StopOffset   = static_cast<double>(Input_StopTicks.GetInt()) * sc.TickSize;

    s_SCNewOrder NewOrder;
    NewOrder.OrderQuantity            = static_cast<double>(OrderQty);
    NewOrder.OrderType                = SCT_ORDERTYPE_MARKET;
    NewOrder.TimeInForce              = SCT_TIF_DAY;
    NewOrder.Target1Offset            = TargetOffset;
    NewOrder.AttachedOrderTarget1Type = SCT_ORDERTYPE_LIMIT;
    NewOrder.Stop1Offset              = StopOffset;
    NewOrder.AttachedOrderStop1Type   = SCT_ORDERTYPE_STOP;
    NewOrder.TextTag                  = "Bench06_EMA_Long";

    const double Result = sc.BuyEntry(NewOrder);
    if (Result > 0.0)
    {
        r_LastOrderBarIndex          = sc.Index;
        Subgraph_BuySignal[sc.Index] = sc.Low[sc.Index] - (2.0 * sc.TickSize);
    }
}
