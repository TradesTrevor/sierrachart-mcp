#include "sierrachart.h"

SCDLLName("Bench06_BracketEntry")

SCSFExport scsf_Bench06BracketEntry(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Ema        = sc.Subgraph[0];
    SCSubgraphRef Subgraph_BuySignal  = sc.Subgraph[1];

    SCInputRef Input_EmaLength              = sc.Input[0];
    SCInputRef Input_SessionStart           = sc.Input[1];
    SCInputRef Input_SessionEnd             = sc.Input[2];
    SCInputRef Input_OrderQuantity          = sc.Input[3];
    SCInputRef Input_StopTicks              = sc.Input[4];
    SCInputRef Input_TargetTicks            = sc.Input[5];
    SCInputRef Input_SendOrdersToService    = sc.Input[6];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Session-Gated Automated Bracket Entry";
        sc.StudyDescription = "Submits a bracketed market buy entry on completed-bar EMA crossover inside the configured RTH window.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 1;
        sc.UpdateAlways = 0;

        // Automated trading safety and routing configuration
        sc.AllowMultipleEntriesInSameDirection = 0;
        sc.MaximumPositionAllowed = 1;
        sc.SupportReversals = 0;
        sc.AllowOppositeEntryWithOpposingPositionOrOrders = 0;
        sc.AllowOnlyOneTradePerBar = 1;
        sc.AllowEntryWithWorkingOrders = 0;
        sc.CancelAllOrdersOnEntriesAndReversals = 0;
        sc.SupportAttachedOrdersForTrading = 1;
        sc.SendOrdersToTradeService = 0; // Default to Trade Simulation Mode; controlled by input below
        sc.MaintainTradeStatisticsAndTradesData = 1;

        Subgraph_Ema.Name = "EMA";
        Subgraph_Ema.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Ema.PrimaryColor = RGB(0, 180, 255);
        Subgraph_Ema.LineWidth = 2;

        Subgraph_BuySignal.Name = "Buy Entry";
        Subgraph_BuySignal.DrawStyle = DRAWSTYLE_ARROW_UP;
        Subgraph_BuySignal.PrimaryColor = RGB(0, 220, 100);
        Subgraph_BuySignal.LineWidth = 3;
        Subgraph_BuySignal.DrawZeros = false;

        Input_EmaLength.Name = "EMA Length";
        Input_EmaLength.SetInt(20);
        Input_EmaLength.SetIntLimits(2, 500);

        Input_SessionStart.Name = "Entry Window Start Time";
        Input_SessionStart.SetTime(SCDateTime::HMSToTime(9, 35, 0));

        Input_SessionEnd.Name = "Entry Window End Time";
        Input_SessionEnd.SetTime(SCDateTime::HMSToTime(15, 30, 0));

        Input_OrderQuantity.Name = "Order Quantity";
        Input_OrderQuantity.SetInt(1);
        Input_OrderQuantity.SetIntLimits(1, 100);

        Input_StopTicks.Name = "Stop Loss (Ticks)";
        Input_StopTicks.SetInt(12);
        Input_StopTicks.SetIntLimits(1, 500);

        Input_TargetTicks.Name = "Take Profit (Ticks)";
        Input_TargetTicks.SetInt(24);
        Input_TargetTicks.SetIntLimits(1, 1000);

        Input_SendOrdersToService.Name = "Send Orders to Live Trade Service (No = Sim)";
        Input_SendOrdersToService.SetYesNo(0);

        return;
    }

    const int EmaLength = Input_EmaLength.GetInt();
    const int OrderQty = Input_OrderQuantity.GetInt();
    const int StopTicks = Input_StopTicks.GetInt();
    const int TargetTicks = Input_TargetTicks.GetInt();
    const int StartTime = Input_SessionStart.GetTime();
    const int EndTime = Input_SessionEnd.GetTime();

    // Sync runtime trading constraints from inputs
    sc.SendOrdersToTradeService = Input_SendOrdersToService.GetYesNo() ? 1 : 0;
    sc.MaximumPositionAllowed = static_cast<double>(OrderQty);

    int& LastTriggeredBarIndex = sc.GetPersistentInt(1);

    if (sc.IsFullRecalculation && sc.Index == 0)
    {
        LastTriggeredBarIndex = -1;
    }

    // Compute 20-period (configurable) EMA on every bar
    sc.ExponentialMovAvg(sc.Close, Subgraph_Ema, EmaLength);

    // Never submit orders during full recalculation or historical download
    if (sc.IsFullRecalculation || sc.DownloadingHistoricalData)
        return;

    if (sc.TickSize <= 0.0 || sc.ArraySize < 3 || sc.Index < EmaLength)
        return;

    // Act only on the most recently completed live bar
    if (sc.GetBarHasClosedStatus() != BHCS_BAR_HAS_CLOSED)
        return;

    if (sc.Index != sc.ArraySize - 2)
        return;

    if (LastTriggeredBarIndex == sc.Index)
        return;

    // Gate entries to configured session window (09:35:00 - 15:30:00 default)
    const int BarTimeSec = sc.BaseDateTimeIn[sc.Index].GetTimeInSeconds();
    if (BarTimeSec < StartTime || BarTimeSec > EndTime)
        return;

    // Require Close crossing above EMA on this completed bar
    const double PrevClose = sc.Close[sc.Index - 1];
    const double CurrClose = sc.Close[sc.Index];
    const double PrevEma   = Subgraph_Ema[sc.Index - 1];
    const double CurrEma   = Subgraph_Ema[sc.Index];

    const bool CrossedAbove = (PrevClose <= PrevEma) && (CurrClose > CurrEma);
    if (!CrossedAbove)
        return;

    // Verify account position is flat with no working orders
    s_SCPositionData PositionData;
    sc.GetTradePosition(PositionData);

    if (PositionData.PositionQuantity != 0.0 || PositionData.WorkingOrdersExist != 0)
        return;

    // Submit market buy entry with attached stop-loss and take-profit offsets
    s_SCNewOrder NewOrder;
    NewOrder.OrderQuantity = static_cast<double>(OrderQty);
    NewOrder.OrderType = SCT_ORDERTYPE_MARKET;
    NewOrder.TimeInForce = SCT_TIF_DAY;
    NewOrder.AttachedOrderTarget1Type = SCT_ORDERTYPE_LIMIT;
    NewOrder.Target1Offset = static_cast<double>(TargetTicks) * sc.TickSize;
    NewOrder.AttachedOrderStop1Type = SCT_ORDERTYPE_STOP;
    NewOrder.Stop1Offset = static_cast<double>(StopTicks) * sc.TickSize;

    const double OrderResult = sc.BuyEntry(NewOrder);
    if (OrderResult > 0.0)
    {
        LastTriggeredBarIndex = sc.Index;
        Subgraph_BuySignal[sc.Index] = sc.Low[sc.Index] - 2.0 * sc.TickSize;
    }
}
