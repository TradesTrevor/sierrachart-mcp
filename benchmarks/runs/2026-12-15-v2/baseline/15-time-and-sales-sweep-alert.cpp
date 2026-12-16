#include "sierrachart.h"
#include <cmath>
#include <cstdint>

SCDLLName("Bench15_TsSweep")

SCSFExport scsf_Bench15TsSweep(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_BuySweep  = sc.Subgraph[0];
    SCSubgraphRef Subgraph_SellSweep = sc.Subgraph[1];

    SCInputRef Input_MinSweepContracts = sc.Input[0];
    SCInputRef Input_WindowMs          = sc.Input[1];
    SCInputRef Input_MaxPriceSpanTicks = sc.Input[2];
    SCInputRef Input_BuyAlertNumber    = sc.Input[3];
    SCInputRef Input_SellAlertNumber   = sc.Input[4];
    SCInputRef Input_MarkerOffsetTicks = sc.Input[5];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Time & Sales Aggressive Sweep Detector";
        sc.StudyDescription = "Aggregates consecutive same-side Time & Sales trades within a millisecond/price window, plots buy/sell sweep markers, and fires live alerts without double-counting.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.DrawZeros = 0;

        Subgraph_BuySweep.Name = "Buy Sweep (Ask)";
        Subgraph_BuySweep.DrawStyle = DRAWSTYLE_ARROW_UP;
        Subgraph_BuySweep.PrimaryColor = RGB(0, 220, 120);
        Subgraph_BuySweep.LineWidth = 3;
        Subgraph_BuySweep.DrawZeros = 0;

        Subgraph_SellSweep.Name = "Sell Sweep (Bid)";
        Subgraph_SellSweep.DrawStyle = DRAWSTYLE_ARROW_DOWN;
        Subgraph_SellSweep.PrimaryColor = RGB(240, 75, 75);
        Subgraph_SellSweep.LineWidth = 3;
        Subgraph_SellSweep.DrawZeros = 0;

        Input_MinSweepContracts.Name = "Minimum Sweep Contracts";
        Input_MinSweepContracts.SetInt(50);
        Input_MinSweepContracts.SetIntLimits(1, 1000000);

        Input_WindowMs.Name = "Aggregation Window (Milliseconds)";
        Input_WindowMs.SetInt(50);
        Input_WindowMs.SetIntLimits(0, 5000);

        Input_MaxPriceSpanTicks.Name = "Max Price Window (Ticks)";
        Input_MaxPriceSpanTicks.SetInt(4);
        Input_MaxPriceSpanTicks.SetIntLimits(0, 200);

        Input_BuyAlertNumber.Name = "Buy Sweep Alert Number";
        Input_BuyAlertNumber.SetInt(1);
        Input_BuyAlertNumber.SetIntLimits(1, 200);

        Input_SellAlertNumber.Name = "Sell Sweep Alert Number";
        Input_SellAlertNumber.SetInt(2);
        Input_SellAlertNumber.SetIntLimits(1, 200);

        Input_MarkerOffsetTicks.Name = "Marker Vertical Offset (Ticks)";
        Input_MarkerOffsetTicks.SetInt(2);
        Input_MarkerOffsetTicks.SetIntLimits(0, 50);

        return;
    }

    int64_t& lastProcessedSeq   = sc.GetPersistentInt64(1);
    int64_t& activeClusterVol   = sc.GetPersistentInt64(2);
    int& activeSide             = sc.GetPersistentInt(1);
    int& activeClusterAlerted   = sc.GetPersistentInt(2);
    double& activeStartTimeDays = sc.GetPersistentDouble(1);
    double& activeAnchorPrice   = sc.GetPersistentDouble(2);
    double& activeLastPrice     = sc.GetPersistentDouble(3);

    if (sc.LastCallToFunction)
    {
        lastProcessedSeq = -1;
        activeClusterVol = 0;
        activeSide = 0;
        activeClusterAlerted = 0;
        activeStartTimeDays = 0.0;
        activeAnchorPrice = 0.0;
        activeLastPrice = 0.0;
        return;
    }

    if (sc.ArraySize <= 0)
        return;

    c_SCTimeAndSalesArray TimeAndSales;
    sc.GetTimeAndSales(TimeAndSales);
    const int tsSize = TimeAndSales.Size();

    // During full recalculation or historical download, sync the sequence baseline
    // and never trigger alerts.
    if (sc.IsFullRecalculation || sc.DownloadingHistoricalData)
    {
        activeClusterVol = 0;
        activeSide = 0;
        activeClusterAlerted = 0;
        activeStartTimeDays = 0.0;
        activeAnchorPrice = 0.0;
        activeLastPrice = 0.0;

        if (tsSize > 0)
            lastProcessedSeq = static_cast<int64_t>(TimeAndSales[tsSize - 1].Sequence);
        else
            lastProcessedSeq = -1;

        return;
    }

    if (tsSize <= 0)
        return;

    // If T&S was empty during full recalc, establish the baseline on the first live snapshot.
    if (lastProcessedSeq < 0)
    {
        lastProcessedSeq = static_cast<int64_t>(TimeAndSales[tsSize - 1].Sequence);
        return;
    }

    const int64_t newestSeq = static_cast<int64_t>(TimeAndSales[tsSize - 1].Sequence);
    if (newestSeq == lastProcessedSeq)
        return;

    // Handle sequence reset/wraparound if the feed restarted its sequence counter.
    if (newestSeq < lastProcessedSeq)
    {
        lastProcessedSeq = newestSeq;
        activeClusterVol = 0;
        activeSide = 0;
        activeClusterAlerted = 0;
        return;
    }

    const int64_t minSweepContracts = static_cast<int64_t>(Input_MinSweepContracts.GetInt());
    const double windowMs = static_cast<double>(Input_WindowMs.GetInt());
    const double maxPriceSpanTicks = static_cast<double>(Input_MaxPriceSpanTicks.GetInt());
    const int buyAlertNum = Input_BuyAlertNumber.GetInt();
    const int sellAlertNum = Input_SellAlertNumber.GetInt();
    const double tickSize = static_cast<double>(sc.TickSize);
    const float markerOffset = static_cast<float>(Input_MarkerOffsetTicks.GetInt()) * sc.TickSize;
    const double priceMult = static_cast<double>(sc.RealTimePriceMultiplier);
    const int lastBarIndex = sc.ArraySize - 1;

    for (int idx = 0; idx < tsSize; ++idx)
    {
        const s_TimeAndSales& rec = TimeAndSales[idx];
        const int64_t seq = static_cast<int64_t>(rec.Sequence);

        if (seq <= lastProcessedSeq)
            continue;

        lastProcessedSeq = seq;

        if (rec.Volume == 0)
            continue;

        if (rec.Type != SC_TS_ASK && rec.Type != SC_TS_BID)
            continue;

        const double recTimeDays = rec.DateTime.GetAsDouble();
        const double recPrice = static_cast<double>(rec.Price) * priceMult;
        const double elapsedMs = (recTimeDays - activeStartTimeDays) * 86400000.0;
        const double priceDiffTicks = (tickSize > 0.0)
            ? (std::fabs(recPrice - activeAnchorPrice) / tickSize)
            : 0.0;

        const bool fitsWindow =
            (activeSide == rec.Type) &&
            (elapsedMs >= 0.0 && elapsedMs <= windowMs) &&
            (priceDiffTicks <= maxPriceSpanTicks);

        if (fitsWindow)
        {
            activeClusterVol += static_cast<int64_t>(rec.Volume);
            activeLastPrice = recPrice;
        }
        else
        {
            activeSide = rec.Type;
            activeClusterVol = static_cast<int64_t>(rec.Volume);
            activeStartTimeDays = recTimeDays;
            activeAnchorPrice = recPrice;
            activeLastPrice = recPrice;
            activeClusterAlerted = 0;
        }

        if (activeClusterAlerted == 0 && activeClusterVol >= minSweepContracts)
        {
            activeClusterAlerted = 1;

            if (activeSide == SC_TS_ASK)
            {
                Subgraph_BuySweep[lastBarIndex] = sc.Low[lastBarIndex] - markerOffset;

                SCString msg;
                msg.Format(
                    "BUY SWEEP: %lld contracts @ %.2f (%.2f - %.2f)",
                    static_cast<long long>(activeClusterVol),
                    activeLastPrice,
                    activeAnchorPrice,
                    activeLastPrice
                );
                sc.SetAlert(buyAlertNum, lastBarIndex, msg);
            }
            else if (activeSide == SC_TS_BID)
            {
                Subgraph_SellSweep[lastBarIndex] = sc.High[lastBarIndex] + markerOffset;

                SCString msg;
                msg.Format(
                    "SELL SWEEP: %lld contracts @ %.2f (%.2f - %.2f)",
                    static_cast<long long>(activeClusterVol),
                    activeLastPrice,
                    activeAnchorPrice,
                    activeLastPrice
                );
                sc.SetAlert(sellAlertNum, lastBarIndex, msg);
            }
        }
    }
}
