#include "sierrachart.h"

#include <cmath>

SCDLLName("Bench14_RthVwap")

SCSFExport scsf_Bench14RthVwap(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_VWAP     = sc.Subgraph[0];
    SCSubgraphRef Subgraph_Plus1SD  = sc.Subgraph[1];
    SCSubgraphRef Subgraph_Minus1SD = sc.Subgraph[2];
    SCSubgraphRef Subgraph_Plus2SD  = sc.Subgraph[3];
    SCSubgraphRef Subgraph_Minus2SD = sc.Subgraph[4];

    SCInputRef Input_RTHStartTime   = sc.Input[0];
    SCInputRef Input_PriceSource    = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName = "RTH-Anchored VWAP & StdDev Bands";
        sc.StudyDescription = "Computes RTH-anchored VWAP and +/-1 SD and +/-2 SD volume-weighted bands in double precision, resetting each CME trading day at the RTH start time.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.ValueFormat = VALUEFORMAT_INHERITED;

        Subgraph_VWAP.Name = "RTH VWAP";
        Subgraph_VWAP.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_VWAP.PrimaryColor = RGB(255, 215, 0);
        Subgraph_VWAP.LineWidth = 2;
        Subgraph_VWAP.DrawZeros = 0;

        Subgraph_Plus1SD.Name = "+1 SD";
        Subgraph_Plus1SD.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Plus1SD.PrimaryColor = RGB(90, 190, 255);
        Subgraph_Plus1SD.LineWidth = 1;
        Subgraph_Plus1SD.DrawZeros = 0;

        Subgraph_Minus1SD.Name = "-1 SD";
        Subgraph_Minus1SD.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Minus1SD.PrimaryColor = RGB(90, 190, 255);
        Subgraph_Minus1SD.LineWidth = 1;
        Subgraph_Minus1SD.DrawZeros = 0;

        Subgraph_Plus2SD.Name = "+2 SD";
        Subgraph_Plus2SD.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Plus2SD.PrimaryColor = RGB(180, 120, 255);
        Subgraph_Plus2SD.LineWidth = 1;
        Subgraph_Plus2SD.DrawZeros = 0;

        Subgraph_Minus2SD.Name = "-2 SD";
        Subgraph_Minus2SD.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Minus2SD.PrimaryColor = RGB(180, 120, 255);
        Subgraph_Minus2SD.LineWidth = 1;
        Subgraph_Minus2SD.DrawZeros = 0;

        Input_RTHStartTime.Name = "RTH Anchor Start Time";
        Input_RTHStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_PriceSource.Name = "Price Source";
        Input_PriceSource.SetCustomInputStrings("HLC/3 (Typical);HL/2 (Mid);Close");
        Input_PriceSource.SetCustomInputIndex(0);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int rthStartSeconds = Input_RTHStartTime.GetTime();
    const int priceMode = Input_PriceSource.GetIndex();

    // Rewind to the first bar of the trading day containing UpdateStartIndex
    // so live intra-bar ticks never double-count cumulative volume or variance.
    int startIndex = sc.UpdateStartIndex;
    if (startIndex < 0)
        startIndex = 0;
    if (startIndex >= sc.ArraySize)
        startIndex = sc.ArraySize - 1;

    if (startIndex > 0)
    {
        const int targetTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[startIndex]);
        while (startIndex > 0 && sc.GetTradingDayDate(sc.BaseDateTimeIn[startIndex - 1]) == targetTradingDay)
        {
            --startIndex;
        }
    }

    int currentTradingDay = -1;
    bool sessionActive = false;
    double cumVolume = 0.0;
    double cumPV = 0.0;
    double cumM2 = 0.0;
    double runningMean = 0.0;

    for (int i = startIndex; i < sc.ArraySize; ++i)
    {
        const SCDateTime barDateTime = sc.BaseDateTimeIn[i];
        const int tradingDay = sc.GetTradingDayDate(barDateTime);

        if (tradingDay != currentTradingDay)
        {
            currentTradingDay = tradingDay;
            sessionActive = false;
            cumVolume = 0.0;
            cumPV = 0.0;
            cumM2 = 0.0;
            runningMean = 0.0;
        }

        const SCDateTime rthAnchorDT(tradingDay, rthStartSeconds);

        if (barDateTime < rthAnchorDT)
        {
            Subgraph_VWAP[i]     = 0.0f;
            Subgraph_Plus1SD[i]  = 0.0f;
            Subgraph_Minus1SD[i] = 0.0f;
            Subgraph_Plus2SD[i]  = 0.0f;
            Subgraph_Minus2SD[i] = 0.0f;
            continue;
        }

        if (!sessionActive)
        {
            sessionActive = true;
            cumVolume = 0.0;
            cumPV = 0.0;
            cumM2 = 0.0;
            runningMean = 0.0;
        }

        double price = 0.0;
        if (priceMode == 0)
        {
            price = (static_cast<double>(sc.High[i]) + static_cast<double>(sc.Low[i]) + static_cast<double>(sc.Close[i])) / 3.0;
        }
        else if (priceMode == 1)
        {
            price = 0.5 * (static_cast<double>(sc.High[i]) + static_cast<double>(sc.Low[i]));
        }
        else
        {
            price = static_cast<double>(sc.Close[i]);
        }

        const double barVolume = static_cast<double>(sc.Volume[i]);

        // Online weighted Welford update in double precision to avoid catastrophic cancellation.
        if (barVolume > 0.0)
        {
            const double prevMean = (cumVolume > 0.0) ? runningMean : price;
            const double delta = price - prevMean;

            cumVolume += barVolume;
            cumPV += price * barVolume;
            runningMean = cumPV / cumVolume;

            const double delta2 = price - runningMean;
            cumM2 += barVolume * delta * delta2;
        }

        if (cumVolume > 0.0)
        {
            const double vwap = cumPV / cumVolume;
            double variance = cumM2 / cumVolume;
            if (variance < 0.0)
                variance = 0.0;

            const double sd = std::sqrt(variance);

            Subgraph_VWAP[i]     = static_cast<float>(vwap);
            Subgraph_Plus1SD[i]  = static_cast<float>(vwap + sd);
            Subgraph_Minus1SD[i] = static_cast<float>(vwap - sd);
            Subgraph_Plus2SD[i]  = static_cast<float>(vwap + 2.0 * sd);
            Subgraph_Minus2SD[i] = static_cast<float>(vwap - 2.0 * sd);
        }
        else
        {
            Subgraph_VWAP[i]     = 0.0f;
            Subgraph_Plus1SD[i]  = 0.0f;
            Subgraph_Minus1SD[i] = 0.0f;
            Subgraph_Plus2SD[i]  = 0.0f;
            Subgraph_Minus2SD[i] = 0.0f;
        }
    }
}
