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
    SCInputRef Input_MaxSlipTicks      = sc.Input[2];
    SCInputRef Input_AlertNumber       = sc.Input[3];
    SCInputRef Input_MarkerOffsetTicks = sc.Input[4];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench15: Time & Sales Aggressive Sweep Detector";
        sc.StudyDescription = "Tracks Time & Sales sequence numbers, aggregates consecutive bid/ask prints within a millisecond/price window, plots sweep markers, and fires live alerts.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;

        Subgraph_BuySweep.Name = "Buy Sweep";
        Subgraph_BuySweep.DrawStyle = DRAWSTYLE_ARROW_UP;
        Subgraph_BuySweep.LineWidth = 3;
        Subgraph_BuySweep.PrimaryColor = RGB(0, 220, 120);
        Subgraph_BuySweep.DrawZeros = 0;

        Subgraph_SellSweep.Name = "Sell Sweep";
        Subgraph_SellSweep.DrawStyle = DRAWSTYLE_ARROW_DOWN;
        Subgraph_SellSweep.LineWidth = 3;
        Subgraph_SellSweep.PrimaryColor = RGB(240, 70, 70);
        Subgraph_SellSweep.DrawZeros = 0;

        Input_MinSweepContracts.Name = "Minimum Sweep Contracts";
        Input_MinSweepContracts.SetInt(50);
        Input_MinSweepContracts.SetIntLimits(1, 1000000);

        Input_WindowMs.Name = "Sweep Time Window (ms)";
        Input_WindowMs.SetInt(50);
        Input_WindowMs.SetIntLimits(0, 5000);

        Input_MaxSlipTicks.Name = "Max Price Window (Ticks)";
        Input_MaxSlipTicks.SetInt(4);
        Input_MaxSlipTicks.SetIntLimits(0, 100);

        Input_AlertNumber.Name = "Alert Number";
        Input_AlertNumber.SetInt(1);
        Input_AlertNumber.SetIntLimits(1, 200);

        Input_MarkerOffsetTicks.Name = "Marker Offset (Ticks)";
        Input_MarkerOffsetTicks.SetInt(2);
        Input_MarkerOffsetTicks.SetIntLimits(0, 50);

        return;
    }

    if (sc.LastCallToFunction || sc.ArraySize <= 0)
        return;

    int64_t& r_LastSequence   = sc.GetPersistentInt64(1);
    int64_t& r_BurstStartMs   = sc.GetPersistentInt64(2);
    int&     r_BurstSide      = sc.GetPersistentInt(1);
    int&     r_BurstTriggered = sc.GetPersistentInt(2);
    double&  r_BurstVolume    = sc.GetPersistentDouble(1);
    double&  r_BurstAnchorPx  = sc.GetPersistentDouble(2);

    c_SCTimeAndSalesArray TSArray;
    sc.GetTimeAndSales(TSArray);

    // On full recalculation, reset state and baseline sequence number without alerting.
    if (sc.IsFullRecalculation)
    {
        for (int i = 0; i < sc.ArraySize; ++i)
        {
            Subgraph_BuySweep[i] = 0.0;
            Subgraph_SellSweep[i] = 0.0;
        }

        r_BurstSide = 0;
        r_BurstTriggered = 0;
        r_BurstStartMs = 0;
        r_BurstVolume = 0.0;
        r_BurstAnchorPx = 0.0;

        if (TSArray.Size() > 0)
            r_LastSequence = static_cast<int64_t>(TSArray[TSArray.Size() - 1].Sequence);
        else
            r_LastSequence = 0;

        return;
    }

    if (TSArray.Size() == 0)
        return;

    // First live call after startup: establish sequence baseline so historical buffer is not double-counted or alerted.
    if (r_LastSequence == 0)
    {
        r_LastSequence = static_cast<int64_t>(TSArray[TSArray.Size() - 1].Sequence);
        return;
    }

    const double minSweepVol = static_cast<double>(Input_MinSweepContracts.GetInt());
    const int64_t windowMs = static_cast<int64_t>(Input_WindowMs.GetInt());
    const double maxPriceDelta = static_cast<double>(Input_MaxSlipTicks.GetInt()) * sc.TickSize + (0.25 * sc.TickSize);
    const int alertNumber = Input_AlertNumber.GetInt();
    const double markerOffset = static_cast<double>(Input_MarkerOffsetTicks.GetInt()) * sc.TickSize;
    const int lastIdx = sc.ArraySize - 1;

    for (unsigned int tsIndex = 0; tsIndex < TSArray.Size(); ++tsIndex)
    {
        s_TimeAndSales record = TSArray[tsIndex];
        record *= sc.RealTimePriceMultiplier;

        const int64_t seq = static_cast<int64_t>(record.Sequence);
        if (seq <= r_LastSequence)
            continue;

        r_LastSequence = seq;

        if (record.Type != SC_TS_BID && record.Type != SC_TS_ASK)
            continue;

        if (record.Volume <= 0.0)
            continue;

        const int64_t recordMs = record.DateTime.AsMillisecondsSinceBaseDate();
        const double price = record.Price;

        const bool sameSide = (record.Type == r_BurstSide);
        const bool withinTime = (recordMs >= r_BurstStartMs) && ((recordMs - r_BurstStartMs) <= windowMs);
        const bool withinPrice = (sc.TickSize <= 0.0) || (std::fabs(price - r_BurstAnchorPx) <= maxPriceDelta);

        if (sameSide && withinTime && withinPrice)
        {
            r_BurstVolume += record.Volume;
        }
        else
        {
            r_BurstSide = record.Type;
            r_BurstStartMs = recordMs;
            r_BurstAnchorPx = price;
            r_BurstVolume = record.Volume;
            r_BurstTriggered = 0;
        }

        if (r_BurstTriggered == 0 && r_BurstVolume >= minSweepVol)
        {
            r_BurstTriggered = 1;

            if (r_BurstSide == SC_TS_ASK)
            {
                Subgraph_BuySweep[lastIdx] = sc.Low[lastIdx] - markerOffset;
                SCString msg;
                msg.Format("BUY SWEEP >= %.0f cts (%.0f @ %.2f)", minSweepVol, r_BurstVolume, price);
                sc.SetAlert(alertNumber, lastIdx, msg);
            }
            else if (r_BurstSide == SC_TS_BID)
            {
                Subgraph_SellSweep[lastIdx] = sc.High[lastIdx] + markerOffset;
                SCString msg;
                msg.Format("SELL SWEEP >= %.0f cts (%.0f @ %.2f)", minSweepVol, r_BurstVolume, price);
                sc.SetAlert(alertNumber, lastIdx, msg);
            }
        }
    }
}
