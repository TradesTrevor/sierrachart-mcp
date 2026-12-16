#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench14_RthVwap")

SCSFExport scsf_Bench14RthVwap(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Vwap    = sc.Subgraph[0];
    SCSubgraphRef Subgraph_Upper1  = sc.Subgraph[1];
    SCSubgraphRef Subgraph_Lower1  = sc.Subgraph[2];
    SCSubgraphRef Subgraph_Upper2  = sc.Subgraph[3];
    SCSubgraphRef Subgraph_Lower2  = sc.Subgraph[4];

    SCInputRef Input_RthStartTime  = sc.Input[0];
    SCInputRef Input_RthEndTime    = sc.Input[1];
    SCInputRef Input_OnlyDuringRth = sc.Input[2];
    SCInputRef Input_Band1Mult     = sc.Input[3];
    SCInputRef Input_Band2Mult     = sc.Input[4];

    if (sc.SetDefaults)
    {
        sc.GraphName = "RTH-Anchored VWAP & StdDev Bands";
        sc.StudyDescription = "Computes RTH-anchored VWAP and +/-1 SD, +/-2 SD volume-weighted standard deviation bands in double precision using CME trading-day dates.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.DrawZeros = 0;

        Subgraph_Vwap.Name = "RTH VWAP";
        Subgraph_Vwap.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Vwap.PrimaryColor = RGB(255, 215, 0);
        Subgraph_Vwap.LineWidth = 2;
        Subgraph_Vwap.DrawZeros = 0;

        Subgraph_Upper1.Name = "+1 SD";
        Subgraph_Upper1.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Upper1.PrimaryColor = RGB(80, 190, 255);
        Subgraph_Upper1.LineWidth = 1;
        Subgraph_Upper1.DrawZeros = 0;

        Subgraph_Lower1.Name = "-1 SD";
        Subgraph_Lower1.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Lower1.PrimaryColor = RGB(80, 190, 255);
        Subgraph_Lower1.LineWidth = 1;
        Subgraph_Lower1.DrawZeros = 0;

        Subgraph_Upper2.Name = "+2 SD";
        Subgraph_Upper2.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_Upper2.PrimaryColor = RGB(190, 130, 255);
        Subgraph_Upper2.LineWidth = 1;
        Subgraph_Upper2.DrawZeros = 0;

        Subgraph_Lower2.Name = "-2 SD";
        Subgraph_Lower2.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_Lower2.PrimaryColor = RGB(190, 130, 255);
        Subgraph_Lower2.LineWidth = 1;
        Subgraph_Lower2.DrawZeros = 0;

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(HMSToTime(9, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(HMSToTime(16, 0, 0));

        Input_OnlyDuringRth.Name = "Plot Only During RTH Window";
        Input_OnlyDuringRth.SetYesNo(0);

        Input_Band1Mult.Name = "Inner Band StdDev Multiplier";
        Input_Band1Mult.SetFloat(1.0f);
        Input_Band1Mult.SetFloatLimits(0.1f, 10.0f);

        Input_Band2Mult.Name = "Outer Band StdDev Multiplier";
        Input_Band2Mult.SetFloat(2.0f);
        Input_Band2Mult.SetFloatLimits(0.1f, 10.0f);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int rthStartSec = Input_RthStartTime.GetTime();
    const int rthEndSec = Input_RthEndTime.GetTime();
    const bool onlyDuringRth = (Input_OnlyDuringRth.GetYesNo() != 0);
    const double band1Mult = static_cast<double>(Input_Band1Mult.GetFloat());
    const double band2Mult = static_cast<double>(Input_Band2Mult.GetFloat());

    // Persistent double-precision state cached at the last finalized bar (ArraySize - 2)
    // so live bar updates run in O(1) without double-counting live bar volume.
    int& cachedIndex      = sc.GetPersistentInt(1);
    int& cachedResetDay   = sc.GetPersistentInt(2);
    int& cachedActive     = sc.GetPersistentInt(3);
    double& cachedCumVol  = sc.GetPersistentDouble(1);
    double& cachedCumPV   = sc.GetPersistentDouble(2);
    double& cachedMean    = sc.GetPersistentDouble(3);
    double& cachedCumVar  = sc.GetPersistentDouble(4);

    if (sc.UpdateStartIndex == 0)
    {
        cachedIndex = -1;
        cachedResetDay = -1;
        cachedActive = 0;
        cachedCumVol = 0.0;
        cachedCumPV = 0.0;
        cachedMean = 0.0;
        cachedCumVar = 0.0;
    }

    int startIndex = sc.UpdateStartIndex;
    int lastResetDay = -1;
    bool sessionActive = false;
    double cumVol = 0.0;
    double cumPV = 0.0;
    double meanPrice = 0.0;
    double cumWeightedM2 = 0.0;

    if (startIndex > 0 && cachedIndex == startIndex - 1)
    {
        lastResetDay = cachedResetDay;
        sessionActive = (cachedActive != 0);
        cumVol = cachedCumVol;
        cumPV = cachedCumPV;
        meanPrice = cachedMean;
        cumWeightedM2 = cachedCumVar;
    }
    else
    {
        // Rebuild from the beginning of the previous trading day (or bar 0) so CME
        // overnight sessions anchored to the prior RTH open remain exact.
        if (startIndex > 0)
        {
            const int targetDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[startIndex]);
            int daysBack = 0;
            int prevDay = targetDay;
            while (startIndex > 0)
            {
                const int d = sc.GetTradingDayDate(sc.BaseDateTimeIn[startIndex - 1]);
                if (d != prevDay)
                {
                    ++daysBack;
                    prevDay = d;
                    if (daysBack >= 2)
                        break;
                }
                --startIndex;
            }
        }
        cachedIndex = -1;
    }

    const int lastFinalizedIndex = sc.ArraySize - 2;

    for (int i = startIndex; i < sc.ArraySize; ++i)
    {
        const SCDateTime& barDT = sc.BaseDateTimeIn[i];
        const int barTradingDay = sc.GetTradingDayDate(barDT);
        const int barTimeSec = barDT.GetTime();

        // Restrict the RTH reset trigger to [rthStartSec, rthEndSec] so CME Globex
        // evening bars (e.g., 18:00 ET with next trading-day date) do not prematurely reset.
        const bool inRthWindow = (barTimeSec >= rthStartSec && barTimeSec <= rthEndSec);

        if (inRthWindow && barTradingDay != lastResetDay)
        {
            lastResetDay = barTradingDay;
            sessionActive = true;
            cumVol = 0.0;
            cumPV = 0.0;
            meanPrice = 0.0;
            cumWeightedM2 = 0.0;
        }

        const bool shouldPlot = sessionActive && (!onlyDuringRth || inRthWindow);

        if (shouldPlot)
        {
            const double typicalPrice = (
                static_cast<double>(sc.High[i]) +
                static_cast<double>(sc.Low[i]) +
                static_cast<double>(sc.Close[i])
            ) / 3.0;
            const double barVol = static_cast<double>(sc.Volume[i]);

            if (barVol > 0.0)
            {
                const double newCumVol = cumVol + barVol;
                const double delta = typicalPrice - meanPrice;
                const double newMean = meanPrice + (barVol / newCumVol) * delta;
                const double delta2 = typicalPrice - newMean;

                cumWeightedM2 += barVol * delta * delta2;
                cumVol = newCumVol;
                cumPV += typicalPrice * barVol;
                meanPrice = newMean;
            }

            if (cumVol > 0.0)
            {
                const double vwap = cumPV / cumVol;
                double variance = cumWeightedM2 / cumVol;
                if (variance < 0.0)
                    variance = 0.0;

                const double stdDev = std::sqrt(variance);

                Subgraph_Vwap[i]   = static_cast<float>(vwap);
                Subgraph_Upper1[i] = static_cast<float>(vwap + band1Mult * stdDev);
                Subgraph_Lower1[i] = static_cast<float>(vwap - band1Mult * stdDev);
                Subgraph_Upper2[i] = static_cast<float>(vwap + band2Mult * stdDev);
                Subgraph_Lower2[i] = static_cast<float>(vwap - band2Mult * stdDev);
            }
            else
            {
                Subgraph_Vwap[i]   = 0.0f;
                Subgraph_Upper1[i] = 0.0f;
                Subgraph_Lower1[i] = 0.0f;
                Subgraph_Upper2[i] = 0.0f;
                Subgraph_Lower2[i] = 0.0f;
            }
        }
        else
        {
            Subgraph_Vwap[i]   = 0.0f;
            Subgraph_Upper1[i] = 0.0f;
            Subgraph_Lower1[i] = 0.0f;
            Subgraph_Upper2[i] = 0.0f;
            Subgraph_Lower2[i] = 0.0f;
        }

        if (i == lastFinalizedIndex)
        {
            cachedIndex = i;
            cachedResetDay = lastResetDay;
            cachedActive = sessionActive ? 1 : 0;
            cachedCumVol = cumVol;
            cachedCumPV = cumPV;
            cachedMean = meanPrice;
            cachedCumVar = cumWeightedM2;
        }
    }
}
