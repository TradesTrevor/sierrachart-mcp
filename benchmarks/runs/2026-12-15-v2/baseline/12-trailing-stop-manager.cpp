#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench12_TrailStop")

SCSFExport scsf_Bench12TrailStop(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_ActiveStop = sc.Subgraph[0];

    SCInputRef Input_Enabled          = sc.Input[0];
    SCInputRef Input_BeTriggerTicks   = sc.Input[1];
    SCInputRef Input_BeOffsetTicks    = sc.Input[2];
    SCInputRef Input_TrailTriggerTicks = sc.Input[3];
    SCInputRef Input_TrailDistTicks   = sc.Input[4];
    SCInputRef Input_SendLiveOrders   = sc.Input[5];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Automated Breakeven & Trailing Stop Manager";
        sc.StudyDescription = "Moves working stop orders to breakeven plus offset and trails favorably once configurable tick profit triggers are reached.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.DrawZeros = 0;

        sc.AllowMultipleEntriesInSameDirection = 1;
        sc.SupportAttachedOrdersForTrading = 1;
        sc.MaximumPositionAllowed = 100;
        sc.SendOrdersToTradeService = 0;

        Subgraph_ActiveStop.Name = "Managed Stop Price";
        Subgraph_ActiveStop.DrawStyle = DRAWSTYLE_POINT;
        Subgraph_ActiveStop.PrimaryColor = RGB(255, 200, 0);
        Subgraph_ActiveStop.LineWidth = 3;
        Subgraph_ActiveStop.DrawZeros = 0;

        Input_Enabled.Name = "Enable Stop Manager";
        Input_Enabled.SetYesNo(1);

        Input_BeTriggerTicks.Name = "Breakeven Profit Trigger (Ticks)";
        Input_BeTriggerTicks.SetInt(12);
        Input_BeTriggerTicks.SetIntLimits(1, 10000);

        Input_BeOffsetTicks.Name = "Breakeven Plus Offset (Ticks)";
        Input_BeOffsetTicks.SetInt(1);
        Input_BeOffsetTicks.SetIntLimits(0, 10000);

        Input_TrailTriggerTicks.Name = "Trail Profit Trigger (Ticks)";
        Input_TrailTriggerTicks.SetInt(20);
        Input_TrailTriggerTicks.SetIntLimits(1, 10000);

        Input_TrailDistTicks.Name = "Trailing Stop Distance (Ticks)";
        Input_TrailDistTicks.SetInt(12);
        Input_TrailDistTicks.SetIntLimits(1, 10000);

        Input_SendLiveOrders.Name = "Send Orders To Trade Service";
        Input_SendLiveOrders.SetYesNo(0);

        return;
    }

    int& lastModifiedOrderId = sc.GetPersistentInt(1);
    double& lastModifiedPrice = sc.GetPersistentDouble(1);

    if (sc.LastCallToFunction)
    {
        lastModifiedOrderId = 0;
        lastModifiedPrice = 0.0;
        return;
    }

    sc.SendOrdersToTradeService = Input_SendLiveOrders.GetYesNo();

    // Never run order modification logic during full recalculation or historical download.
    if (sc.IsFullRecalculation || sc.DownloadingHistoricalData || sc.ArraySize <= 0)
        return;

    if (!Input_Enabled.GetYesNo())
        return;

    const double tickSize = static_cast<double>(sc.TickSize);
    if (tickSize <= 0.0)
        return;

    s_SCPositionData PositionData;
    sc.GetTradePosition(PositionData);

    // Do nothing when flat.
    if (PositionData.PositionQuantity == 0)
    {
        lastModifiedOrderId = 0;
        lastModifiedPrice = 0.0;
        return;
    }

    s_SCTradeOrder StopOrder;
    if (sc.GetNearestStopOrder(StopOrder) <= 0)
        return;

    const int lastIndex = sc.ArraySize - 1;
    const double currentPrice = static_cast<double>(sc.Close[lastIndex]);
    const double entryPrice = PositionData.AveragePrice;
    const double currentStopPrice = StopOrder.Price1;

    const int beTriggerTicks = Input_BeTriggerTicks.GetInt();
    const int beOffsetTicks = Input_BeOffsetTicks.GetInt();
    const int trailTriggerTicks = Input_TrailTriggerTicks.GetInt();
    const int trailDistTicks = Input_TrailDistTicks.GetInt();

    double desiredStopPrice = currentStopPrice;
    bool shouldModify = false;

    if (PositionData.PositionQuantity > 0)
    {
        // Long position requires a sell stop order.
        if (StopOrder.BuySell != BSE_SELL)
            return;

        const double profitTicks = (currentPrice - entryPrice) / tickSize;

        if (profitTicks >= static_cast<double>(beTriggerTicks))
        {
            const double bePrice = sc.RoundToTickSize(
                entryPrice + static_cast<double>(beOffsetTicks) * tickSize,
                tickSize
            );
            if (bePrice > desiredStopPrice)
                desiredStopPrice = bePrice;
        }

        if (profitTicks >= static_cast<double>(trailTriggerTicks))
        {
            const double trailPrice = sc.RoundToTickSize(
                currentPrice - static_cast<double>(trailDistTicks) * tickSize,
                tickSize
            );
            if (trailPrice > desiredStopPrice)
                desiredStopPrice = trailPrice;
        }

        // Only move stop strictly upward and keep it safely below current market price.
        if (desiredStopPrice > currentStopPrice + 0.5 * tickSize &&
            desiredStopPrice < currentPrice - 0.5 * tickSize)
        {
            shouldModify = true;
        }
    }
    else
    {
        // Short position requires a buy stop order.
        if (StopOrder.BuySell != BSE_BUY)
            return;

        const double profitTicks = (entryPrice - currentPrice) / tickSize;

        if (profitTicks >= static_cast<double>(beTriggerTicks))
        {
            const double bePrice = sc.RoundToTickSize(
                entryPrice - static_cast<double>(beOffsetTicks) * tickSize,
                tickSize
            );
            if (bePrice < desiredStopPrice)
                desiredStopPrice = bePrice;
        }

        if (profitTicks >= static_cast<double>(trailTriggerTicks))
        {
            const double trailPrice = sc.RoundToTickSize(
                currentPrice + static_cast<double>(trailDistTicks) * tickSize,
                tickSize
            );
            if (trailPrice < desiredStopPrice)
                desiredStopPrice = trailPrice;
        }

        // Only move stop strictly downward and keep it safely above current market price.
        if (desiredStopPrice < currentStopPrice - 0.5 * tickSize &&
            desiredStopPrice > currentPrice + 0.5 * tickSize)
        {
            shouldModify = true;
        }
    }

    Subgraph_ActiveStop[lastIndex] = static_cast<float>(currentStopPrice);

    if (!shouldModify)
        return;

    // Avoid sending duplicate modifications while waiting for the previous modification to confirm.
    if (lastModifiedOrderId == StopOrder.InternalOrderID &&
        std::fabs(lastModifiedPrice - desiredStopPrice) < 0.5 * tickSize)
    {
        return;
    }

    s_SCNewOrder ModifyOrder;
    ModifyOrder.InternalOrderID = StopOrder.InternalOrderID;
    ModifyOrder.Price1 = desiredStopPrice;

    const int result = sc.ModifyOrder(ModifyOrder);
    if (result > 0)
    {
        lastModifiedOrderId = StopOrder.InternalOrderID;
        lastModifiedPrice = desiredStopPrice;
        Subgraph_ActiveStop[lastIndex] = static_cast<float>(desiredStopPrice);
    }
}
