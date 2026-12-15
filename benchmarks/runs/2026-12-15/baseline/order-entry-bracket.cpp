#include "sierrachart.h"

SCDLLName("Bench_BracketEntry")

SCSFExport scsf_BenchBracketEntry(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Ema = sc.Subgraph[0];

    SCInputRef Input_EmaLength = sc.Input[0];
    SCInputRef Input_OrderQuantity = sc.Input[1];
    SCInputRef Input_TargetTicks = sc.Input[2];
    SCInputRef Input_StopTicks = sc.Input[3];
    SCInputRef Input_RthStart = sc.Input[4];
    SCInputRef Input_RthEnd = sc.Input[5];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench Bracket Entry";
        sc.AutoLoop = 1;
        sc.GraphRegion = 0;

        sc.AllowMultipleEntriesInSameDirection = false;
        sc.MaximumPositionAllowed = 1;
        sc.SupportReversals = false;
        sc.SendOrdersToTradeService = false;
        sc.AllowOppositeEntryWithOpposingPositionOrOrders = false;
        sc.SupportAttachedOrdersForTrading = false;
        sc.CancelAllOrdersOnEntriesAndReversals = true;
        sc.AllowEntryWithWorkingOrders = false;
        sc.CancelAllWorkingOrdersOnExit = true;
        sc.AllowOnlyOneTradePerBar = true;
        sc.MaintainTradeStatisticsAndTradesData = 1;

        Subgraph_Ema.Name = "EMA 20";
        Subgraph_Ema.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Ema.PrimaryColor = RGB(0, 200, 255);
        Subgraph_Ema.LineWidth = 2;

        Input_EmaLength.Name = "EMA Length";
        Input_EmaLength.SetInt(20);
        Input_EmaLength.SetIntLimits(1, 500);

        Input_OrderQuantity.Name = "Order Quantity";
        Input_OrderQuantity.SetInt(1);
        Input_OrderQuantity.SetIntLimits(1, 100);

        Input_TargetTicks.Name = "Take Profit Offset (Ticks)";
        Input_TargetTicks.SetInt(16);
        Input_TargetTicks.SetIntLimits(1, 1000);

        Input_StopTicks.Name = "Stop Loss Offset (Ticks)";
        Input_StopTicks.SetInt(8);
        Input_StopTicks.SetIntLimits(1, 1000);

        Input_RthStart.Name = "RTH Entry Window Start";
        Input_RthStart.SetTime(SCDateTime::HMSToTime(9, 35, 0));

        Input_RthEnd.Name = "RTH Entry Window End";
        Input_RthEnd.SetTime(SCDateTime::HMSToTime(15, 30, 0));

        return;
    }

    const int EmaLength = Input_EmaLength.GetInt();
    sc.ExponentialMovAvg(sc.Close, Subgraph_Ema, sc.Index, EmaLength);

    if (sc.IsFullRecalculation)
        return;

    if (sc.Index < EmaLength || sc.Index < 1)
        return;

    if (sc.Index != sc.ArraySize - 1)
        return;

    const int BarTimeSec = sc.BaseDateTimeIn[sc.Index].GetTime();
    const int RthStartSec = Input_RthStart.GetTime();
    const int RthEndSec = Input_RthEnd.GetTime();
    if (BarTimeSec < RthStartSec || BarTimeSec > RthEndSec)
        return;

    s_SCPositionData PositionData;
    sc.GetTradePosition(PositionData);
    if (PositionData.PositionQuantity != 0 || PositionData.WorkingOrdersExist)
        return;

    const bool CrossedAboveEma = (sc.Close[sc.Index - 1] <= Subgraph_Ema[sc.Index - 1])
        && (sc.Close[sc.Index] > Subgraph_Ema[sc.Index]);
    if (!CrossedAboveEma)
        return;

    s_SCNewOrder NewOrder;
    NewOrder.OrderQuantity = static_cast<double>(Input_OrderQuantity.GetInt());
    NewOrder.OrderType = SCT_ORDERTYPE_MARKET;
    NewOrder.TimeInForce = SCT_TIF_DAY;
    NewOrder.AttachedOrderTarget1Type = SCT_ORDERTYPE_LIMIT;
    NewOrder.AttachedOrderStop1Type = SCT_ORDERTYPE_STOP;
    NewOrder.Target1Offset = static_cast<double>(Input_TargetTicks.GetInt()) * sc.TickSize;
    NewOrder.Stop1Offset = static_cast<double>(Input_StopTicks.GetInt()) * sc.TickSize;

    sc.BuyEntry(NewOrder);
}
