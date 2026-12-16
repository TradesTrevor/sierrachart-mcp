#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench12_TrailStop")

SCSFExport scsf_Bench12TrailStop(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_ActiveStop = sc.Subgraph[0];

    SCInputRef Input_Enabled               = sc.Input[0];
    SCInputRef Input_BreakevenTriggerTicks = sc.Input[1];
    SCInputRef Input_BreakevenOffsetTicks  = sc.Input[2];
    SCInputRef Input_TrailTriggerTicks     = sc.Input[3];
    SCInputRef Input_TrailDistanceTicks    = sc.Input[4];
    SCInputRef Input_SendLiveOrders        = sc.Input[5];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench12: Breakeven & Trailing Stop Manager";
        sc.StudyDescription = "Moves the nearest working stop order to breakeven plus offset on profit trigger and trails favorably once past trail trigger.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;

        sc.SupportAttachedOrdersForTrading = 1;
        sc.AllowMultipleEntriesInSameDirection = 0;
        sc.AllowOnlyOneTradePerBar = 1;

        Subgraph_ActiveStop.Name = "Managed Stop";
        Subgraph_ActiveStop.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_ActiveStop.LineWidth = 2;
        Subgraph_ActiveStop.PrimaryColor = RGB(255, 180, 50);
        Subgraph_ActiveStop.DrawZeros = 0;

        Input_Enabled.Name = "Enable Stop Manager";
        Input_Enabled.SetYesNo(1);

        Input_BreakevenTriggerTicks.Name = "Breakeven Trigger (Ticks)";
        Input_BreakevenTriggerTicks.SetInt(12);
        Input_BreakevenTriggerTicks.SetIntLimits(1, 10000);

        Input_BreakevenOffsetTicks.Name = "Breakeven Offset (Ticks)";
        Input_BreakevenOffsetTicks.SetInt(2);
        Input_BreakevenOffsetTicks.SetIntLimits(0, 10000);

        Input_TrailTriggerTicks.Name = "Trail Trigger (Ticks)";
        Input_TrailTriggerTicks.SetInt(20);
        Input_TrailTriggerTicks.SetIntLimits(1, 10000);

        Input_TrailDistanceTicks.Name = "Trail Distance (Ticks)";
        Input_TrailDistanceTicks.SetInt(12);
        Input_TrailDistanceTicks.SetIntLimits(1, 10000);

        Input_SendLiveOrders.Name = "Send Modifications To Trade Service";
        Input_SendLiveOrders.SetYesNo(0);

        return;
    }

    if (sc.LastCallToFunction)
        return;

    // Never modify orders during full recalculation.
    if (sc.IsFullRecalculation)
        return;

    if (!Input_Enabled.GetYesNo())
        return;

    if (sc.ArraySize <= 0 || sc.TickSize <= 0.0)
        return;

    sc.SendOrdersToTradeService = Input_SendLiveOrders.GetYesNo() ? (!sc.GlobalTradeSimulationIsOn) : 0;

    s_SCPositionData PositionData;
    sc.GetTradePosition(PositionData);

    const int lastIdx = sc.ArraySize - 1;

    // Never run order modification logic when flat.
    if (PositionData.PositionQuantity == 0.0)
    {
        Subgraph_ActiveStop[lastIdx] = 0.0;
        return;
    }

    s_SCTradeOrder StopOrder;
    const int stopLookupResult = sc.GetNearestStopOrder(StopOrder);
    if (stopLookupResult == SCTRADING_ORDER_ERROR || stopLookupResult == 0 || StopOrder.InternalOrderID == 0)
        return;

    if (!StopOrder.IsWorking() || IsPendingModifyOrderStatus(StopOrder.OrderStatusCode))
        return;

    const double tickSize = sc.TickSize;
    const double lastPrice = sc.Close[lastIdx];
    const double avgEntryPrice = PositionData.AveragePrice;
    const double currentStopPrice = StopOrder.Price1;

    Subgraph_ActiveStop[lastIdx] = currentStopPrice;

    const int beTriggerTicks   = Input_BreakevenTriggerTicks.GetInt();
    const int beOffsetTicks    = Input_BreakevenOffsetTicks.GetInt();
    const int trailTriggerTicks = Input_TrailTriggerTicks.GetInt();
    const int trailDistTicks   = Input_TrailDistanceTicks.GetInt();

    double candidateStop = currentStopPrice;
    bool favorableMoveFound = false;

    if (PositionData.PositionQuantity > 0.0)
    {
        const double profitTicks = (lastPrice - avgEntryPrice) / tickSize;

        if (profitTicks >= static_cast<double>(beTriggerTicks))
        {
            const double beStop = sc.RoundToTickSize(avgEntryPrice + static_cast<double>(beOffsetTicks) * tickSize);
            if (beStop > candidateStop)
            {
                candidateStop = beStop;
                favorableMoveFound = true;
            }
        }

        if (profitTicks >= static_cast<double>(trailTriggerTicks))
        {
            const double trailStop = sc.RoundToTickSize(lastPrice - static_cast<double>(trailDistTicks) * tickSize);
            if (trailStop > candidateStop)
            {
                candidateStop = trailStop;
                favorableMoveFound = true;
            }
        }

        // Only move stop strictly upward and keep below current market price.
        if (!favorableMoveFound)
            return;

        if (!sc.FormattedEvaluateUsingDoubles(candidateStop, sc.BaseGraphValueFormat, GREATER_OPERATOR, currentStopPrice, sc.BaseGraphValueFormat))
            return;

        if (!sc.FormattedEvaluateUsingDoubles(candidateStop, sc.BaseGraphValueFormat, LESS_OPERATOR, lastPrice, sc.BaseGraphValueFormat))
            return;
    }
    else
    {
        const double profitTicks = (avgEntryPrice - lastPrice) / tickSize;

        if (profitTicks >= static_cast<double>(beTriggerTicks))
        {
            const double beStop = sc.RoundToTickSize(avgEntryPrice - static_cast<double>(beOffsetTicks) * tickSize);
            if (beStop < candidateStop)
            {
                candidateStop = beStop;
                favorableMoveFound = true;
            }
        }

        if (profitTicks >= static_cast<double>(trailTriggerTicks))
        {
            const double trailStop = sc.RoundToTickSize(lastPrice + static_cast<double>(trailDistTicks) * tickSize);
            if (trailStop < candidateStop)
            {
                candidateStop = trailStop;
                favorableMoveFound = true;
            }
        }

        // Only move stop strictly downward and keep above current market price.
        if (!favorableMoveFound)
            return;

        if (!sc.FormattedEvaluateUsingDoubles(candidateStop, sc.BaseGraphValueFormat, LESS_OPERATOR, currentStopPrice, sc.BaseGraphValueFormat))
            return;

        if (!sc.FormattedEvaluateUsingDoubles(candidateStop, sc.BaseGraphValueFormat, GREATER_OPERATOR, lastPrice, sc.BaseGraphValueFormat))
            return;
    }

    // Avoid redundant modify requests to the same target price.
    if (sc.FormattedEvaluateUsingDoubles(StopOrder.LastModifyPrice1, sc.BaseGraphValueFormat, EQUAL_OPERATOR, candidateStop, sc.BaseGraphValueFormat))
        return;

    s_SCNewOrder ModifyOrder;
    ModifyOrder.InternalOrderID = StopOrder.InternalOrderID;
    ModifyOrder.Price1 = candidateStop;

    const int modifyResult = sc.ModifyOrder(ModifyOrder);
    if (modifyResult > 0)
    {
        Subgraph_ActiveStop[lastIdx] = candidateStop;
    }
}
