#include "sierrachart.h"

#include <climits>
#include <cmath>
#include <cstdint>

SCDLLName("Bench15_TsSweep")

SCSFExport scsf_Bench15TsSweep(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_BuySweep  = sc.Subgraph[0];
    SCSubgraphRef Subgraph_SellSweep = sc.Subgraph[1];

    SCInputRef Input_MinSweepContracts = sc.Input[0];
    SCInputRef Input_WindowMs          = sc.Input[1];
    SCInputRef Input_MaxPriceStepTicks = sc.Input[2];
    SCInputRef Input_AlertNumber       = sc.Input[3];
    SCInputRef Input_MarkerOffsetTicks = sc.Input[4];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Time & Sales Aggressive Sweep Detector";
        sc.StudyDescription = "Aggregates consecutive bid/ask Time & Sales trades within a tight millisecond/price window, plots buy/sell sweep markers, and alerts on live sweeps.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.ValueFormat = VALUEFORMAT_INHERITED;
        sc.AlertOnlyOncePerBar = 0;

        Subgraph_BuySweep.Name = "Buy Sweep (Ask)";
        Subgraph_BuySweep.DrawStyle = DRAWSTYLE_ARROW_UP;
        Subgraph_BuySweep.PrimaryColor = RGB(0, 220, 120);
        Subgraph_BuySweep.LineWidth = 3;
        Subgraph_BuySweep.DrawZeros = 0;

        Subgraph_SellSweep.Name = "Sell Sweep (Bid)";
        Subgraph_SellSweep.DrawStyle = DRAWSTYLE_ARROW_DOWN;
        Subgraph_SellSweep.PrimaryColor = RGB(240, 70, 70);
        Subgraph_SellSweep.LineWidth = 3;
        Subgraph_SellSweep.DrawZeros = 0;

        Input_MinSweepContracts.Name = "Minimum Sweep Contracts";
        Input_MinSweepContracts.SetInt(50);
        Input_MinSweepContracts.SetIntLimits(1, 1000000);

        Input_WindowMs.Name = "Aggregation Window (Milliseconds)";
        Input_WindowMs.SetInt(5);
        Input_WindowMs.SetIntLimits(0, 5000);

        Input_MaxPriceStepTicks.Name = "Max Consecutive Price Step (Ticks)";
        Input_MaxPriceStepTicks.SetInt(4);
        Input_MaxPriceStepTicks.SetIntLimits(0, 100);

        Input_AlertNumber.Name = "Alert Number (0 = Disabled)";
        Input_AlertNumber.SetInt(1);
        Input_AlertNumber.SetIntLimits(0, 200);

        Input_MarkerOffsetTicks.Name = "Marker Offset (Ticks)";
        Input_MarkerOffsetTicks.SetInt(2);
        Input_MarkerOffsetTicks.SetIntLimits(0, 50);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    std::int64_t& r_LastSequence   = sc.GetPersistentInt64(1);
    std::int64_t& r_ClusterTimeMs  = sc.GetPersistentInt64(2);
    int&          r_ClusterSide    = sc.GetPersistentInt(1);
    int&          r_ClusterFired   = sc.GetPersistentInt(2);
    double&       r_ClusterVolume  = sc.GetPersistentDouble(1);
    double&       r_ClusterPrice   = sc.GetPersistentDouble(2);

    if (sc.IsFullRecalculation)
    {
        r_LastSequence  = 0;
        r_ClusterTimeMs = 0;
        r_ClusterSide   = 0;
        r_ClusterFired  = 0;
        r_ClusterVolume = 0.0;
        r_ClusterPrice  = 0.0;

        for (int i = 0; i < sc.ArraySize; ++i)
        {
            Subgraph_BuySweep[i] = 0.0f;
            Subgraph_SellSweep[i] = 0.0f;
        }
    }

    c_SCTimeAndSalesArray TimeSales;
    sc.GetTimeAndSales(TimeSales);

    const unsigned int tsSize = TimeSales.Size();
    if (tsSize == 0 || tsSize == UINT_MAX)
        return;

    // Handle sequence reset (e.g., replay restart or symbol reconnect).
    const std::int64_t newestSeq = static_cast<std::int64_t>(TimeSales[static_cast<int>(tsSize - 1)].Sequence);
    if (r_LastSequence > 0 && newestSeq < r_LastSequence)
    {
        r_LastSequence  = 0;
        r_ClusterTimeMs = 0;
        r_ClusterSide   = 0;
        r_ClusterFired  = 0;
        r_ClusterVolume = 0.0;
        r_ClusterPrice  = 0.0;
    }

    const double minSweepContracts = static_cast<double>(Input_MinSweepContracts.GetInt());
    const std::int64_t windowMs = static_cast<std::int64_t>(Input_WindowMs.GetInt());
    const double tickSize = (sc.TickSize > 0.0) ? sc.TickSize : 0.0001;
    const double maxPriceStep = static_cast<double>(Input_MaxPriceStepTicks.GetInt()) * tickSize + 1e-9;
    const double markerOffset = static_cast<double>(Input_MarkerOffsetTicks.GetInt()) * tickSize;
    const int alertNumber = Input_AlertNumber.GetInt();
    const double volMultiplier = sc.MultiplierFromVolumeValueFormat();

    for (unsigned int idx = 0; idx < tsSize; ++idx)
    {
        s_TimeAndSales record = TimeSales[static_cast<int>(idx)];
        const std::int64_t seq = static_cast<std::int64_t>(record.Sequence);

        // Skip records already processed on earlier study calls.
        if (seq <= r_LastSequence)
            continue;

        r_LastSequence = seq;

        // Only process actual bid/ask trade prints.
        if (record.Type != SC_TS_BID && record.Type != SC_TS_ASK)
            continue;

        record *= sc.RealTimePriceMultiplier;
        const double tradePrice = record.GetPrice();
        const double tradeVol = record.GetVolume() * volMultiplier;
        if (tradeVol <= 0.0)
            continue;

        const std::int64_t tradeTimeMs = record.DateTime.ToUNIXTimeInMilliseconds();

        bool sameWindow = false;
        if (r_ClusterSide == record.Type && tradeTimeMs >= r_ClusterTimeMs && (tradeTimeMs - r_ClusterTimeMs) <= windowMs)
        {
            if (record.Type == SC_TS_ASK)
            {
                // Aggressive buyer lifting offers at same or higher adjacent price levels.
                sameWindow = (tradePrice >= r_ClusterPrice - 1e-9) && (tradePrice <= r_ClusterPrice + maxPriceStep);
            }
            else
            {
                // Aggressive seller hitting bids at same or lower adjacent price levels.
                sameWindow = (tradePrice <= r_ClusterPrice + 1e-9) && (tradePrice >= r_ClusterPrice - maxPriceStep);
            }
        }

        if (sameWindow)
        {
            r_ClusterVolume += tradeVol;
            r_ClusterPrice = tradePrice;
        }
        else
        {
            r_ClusterSide = record.Type;
            r_ClusterTimeMs = tradeTimeMs;
            r_ClusterPrice = tradePrice;
            r_ClusterVolume = tradeVol;
            r_ClusterFired = 0;
        }

        if (r_ClusterFired == 0 && r_ClusterVolume >= minSweepContracts)
        {
            r_ClusterFired = 1;

            // Convert UTC Time & Sales timestamp to chart time zone to find the matching bar.
            SCDateTime chartDT = record.DateTime;
            chartDT += sc.TimeScaleAdjustment;

            int barIndex = sc.GetContainingIndexForSCDateTime(sc.ChartNumber, chartDT);
            if (barIndex < 0 || barIndex >= sc.ArraySize)
                barIndex = sc.ArraySize - 1;

            if (record.Type == SC_TS_ASK)
            {
                Subgraph_BuySweep[barIndex] = static_cast<float>(static_cast<double>(sc.Low[barIndex]) - markerOffset);

                if (!sc.IsFullRecalculation && alertNumber > 0)
                {
                    SCString alertMsg;
                    alertMsg.Format("BUY SWEEP (ASK): %.0f contracts @ %.2f", r_ClusterVolume, tradePrice);
                    sc.SetAlert(alertNumber, barIndex, alertMsg);
                }
            }
            else if (record.Type == SC_TS_BID)
            {
                Subgraph_SellSweep[barIndex] = static_cast<float>(static_cast<double>(sc.High[barIndex]) + markerOffset);

                if (!sc.IsFullRecalculation && alertNumber > 0)
                {
                    SCString alertMsg;
                    alertMsg.Format("SELL SWEEP (BID): %.0f contracts @ %.2f", r_ClusterVolume, tradePrice);
                    sc.SetAlert(alertNumber, barIndex, alertMsg);
                }
            }
        }
    }
}
