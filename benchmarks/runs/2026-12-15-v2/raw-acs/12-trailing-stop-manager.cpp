#include "sierrachart.h"

#include <cmath>

SCDLLName("Bench12_TrailStop")

SCSFExport scsf_Bench12TrailStop(SCStudyInterfaceRef sc)
{
    SCInputRef Input_Enabled          = sc.Input[0];
    SCInputRef Input_BETriggerTicks   = sc.Input[1];
    SCInputRef Input_BEOffsetTicks    = sc.Input[2];
    SCInputRef Input_TrailTriggerTicks = sc.Input[3];
    SCInputRef Input_TrailDistTicks   = sc.Input[4];
    SCInputRef Input_SendLiveOrders   = sc.Input[5];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Automated Breakeven & Trailing Stop Manager";
        sc.StudyDescription = "Moves an active stop order to breakeven plus offset after a profit trigger and trails the stop in the favorable direction.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;

        sc.AllowMultipleEntriesInSameDirection = 0;
        sc.MaximumPositionAllowed = 100;
        sc.SupportReversals = 0;
        sc.SendOrdersToTradeService = 0;
        sc.AllowOppositeEntryWithOpposingPositionOrOrders = 0;
        sc.SupportAttachedOrdersForTrading = 1;
        sc.CancelAllOrdersOnEntriesAndReversals = 0;
        sc.AllowEntryWithWorkingOrders = 0;
        sc.CancelAllWorkingOrdersOnExit = 0;
        sc.AllowOnlyOneTradePerBar = 0;
        sc.MaintainTradeStatisticsAndTradesData = 1;

        Input_Enabled.Name = "Enabled";
        Input_Enabled.SetYesNo(1);

        Input_BETriggerTicks.Name = "Breakeven Trigger (Ticks)";
        Input_BETriggerTicks.SetInt(12);
        Input_BETriggerTicks.SetIntLimits(1, 5000);

        Input_BEOffsetTicks.Name = "Breakeven Offset (Ticks)";
        Input_BEOffsetTicks.SetInt(1);
        Input_BEOffsetTicks.SetIntLimits(0, 500);

        Input_TrailTriggerTicks.Name = "Trailing Start Trigger (Ticks)";
        Input_TrailTriggerTicks.SetInt(20);
        Input_TrailTriggerTicks.SetIntLimits(1, 5000);

        Input_TrailDistTicks.Name = "Trailing Stop Distance (Ticks)";
        Input_TrailDistTicks.SetInt(12);
        Input_TrailDistTicks.SetIntLimits(1, 5000);

        Input_SendLiveOrders.Name = "Send Orders To Trade Service (Live)";
        Input_SendLiveOrders.SetYesNo(0);

        return;
    }

    // Never run order modification logic during full recalculation or historical download.
    if (sc.IsFullRecalculation || sc.ChartIsDownloadingHistoricalData(sc.ChartNumber))
        return;

    if (!Input_Enabled.GetYesNo() || sc.ArraySize <= 0 || sc.TickSize <= 0.0)
        return;

    sc.SendOrdersToTradeService = (Input_SendLiveOrders.GetYesNo() && !sc.GlobalTradeSimulationIsOn) ? 1 : 0;

    s_SCPositionData PositionData;
    sc.GetTradePosition(PositionData);

    // Do nothing when flat.
    if (PositionData.PositionQuantity == 0.0)
        return;

    s_SCTradeOrder StopOrder;
    const int stopLookupResult = sc.GetNearestStopOrder(StopOrder);
    if (stopLookupResult == SCTRADING_ORDER_ERROR)
        return;

    // Only modify working (Open/Held) stop orders that do not already have a pending modify.
    if ((StopOrder.OrderStatusCode != SCT_OSC_OPEN && StopOrder.OrderStatusCode != SCT_OSC_HELD)
        || IsPendingModifyOrderStatus(StopOrder.OrderStatusCode))
    {
        return;
    }

    const double tickSize = sc.TickSize;
    const double lastPrice = static_cast<double>(sc.Close[sc.ArraySize - 1]);
    const double avgEntry = PositionData.AveragePrice;
    const double currentStopPrice = StopOrder.Price1;

    const double beTriggerTicks = static_cast<double>(Input_BETriggerTicks.GetInt());
    const double beOffsetTicks = static_cast<double>(Input_BEOffsetTicks.GetInt());
    const double trailTriggerTicks = static_cast<double>(Input_TrailTriggerTicks.GetInt());
    const double trailDistTicks = static_cast<double>(Input_TrailDistTicks.GetInt());

    double newStopPrice = currentStopPrice;
    bool shouldModify = false;

    if (PositionData.PositionQuantity > 0.0)
    {
        // Long position: stop must be a SELL order and only move upward.
        if (StopOrder.BuySell != BSE_SELL)
            return;

        const double profitTicks = (lastPrice - avgEntry) / tickSize;

        if (profitTicks >= beTriggerTicks)
        {
            const double bePrice = sc.RoundToTickSize(avgEntry + beOffsetTicks * tickSize);
            if (bePrice > newStopPrice)
            {
                newStopPrice = bePrice;
                shouldModify = true;
            }
        }

        if (profitTicks >= trailTriggerTicks)
        {
            const double trailPrice = sc.RoundToTickSize(lastPrice - trailDistTicks * tickSize);
            if (trailPrice > newStopPrice)
            {
                newStopPrice = trailPrice;
                shouldModify = true;
            }
        }

        // Guard: strictly favorable move and safely below current market price.
        if (!shouldModify
            || sc.FormattedEvaluateUsingDoubles(newStopPrice, sc.BaseGraphValueFormat, LESS_EQUAL_OPERATOR, currentStopPrice, sc.BaseGraphValueFormat)
            || newStopPrice >= lastPrice)
        {
            return;
        }
    }
    else
    {
        // Short position: stop must be a BUY order and only move downward.
        if (StopOrder.BuySell != BSE_BUY)
            return;

        const double profitTicks = (avgEntry - lastPrice) / tickSize;

        if (profitTicks >= beTriggerTicks)
        {
            const double bePrice = sc.RoundToTickSize(avgEntry - beOffsetTicks * tickSize);
            if (bePrice < newStopPrice)
            {
                newStopPrice = bePrice;
                shouldModify = true;
            }
        }

        if (profitTicks >= trailTriggerTicks)
        {
            const double trailPrice = sc.RoundToTickSize(lastPrice + trailDistTicks * tickSize);
            if (trailPrice < newStopPrice)
            {
                newStopPrice = trailPrice;
                shouldModify = true;
            }
        }

        // Guard: strictly favorable move and safely above current market price.
        if (!shouldModify
            || sc.FormattedEvaluateUsingDoubles(newStopPrice, sc.BaseGraphValueFormat, GREATER_EQUAL_OPERATOR, currentStopPrice, sc.BaseGraphValueFormat)
            || newStopPrice <= lastPrice)
        {
            return;
        }
    }

    // Avoid sending duplicate modify requests to the same price.
    if (sc.FormattedEvaluateUsingDoubles(StopOrder.LastModifyPrice1, sc.BaseGraphValueFormat, EQUAL_OPERATOR, newStopPrice, sc.BaseGraphValueFormat))
        return;

    s_SCNewOrder ModifyOrder;
    ModifyOrder.InternalOrderID = StopOrder.InternalOrderID;
    ModifyOrder.Price1 = newStopPrice;

    const int modResult = sc.ModifyOrder(ModifyOrder);
    if (modResult < 0)
    {
        SCString msg;
        msg.Format("Bench12_TrailStop: ModifyOrder failed (%d) for OrderID=%lld NewPrice=%.6f",
            modResult, static_cast<long long>(StopOrder.InternalOrderID), newStopPrice);
        sc.AddMessageToLog(msg, 0);
    }
}
