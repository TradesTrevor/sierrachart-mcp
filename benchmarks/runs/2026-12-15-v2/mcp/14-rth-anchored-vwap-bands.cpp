#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench14_RthVwap")

SCSFExport scsf_Bench14RthVwap(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Vwap    = sc.Subgraph[0];
    SCSubgraphRef Subgraph_Plus1Sd = sc.Subgraph[1];
    SCSubgraphRef Subgraph_Min1Sd  = sc.Subgraph[2];
    SCSubgraphRef Subgraph_Plus2Sd = sc.Subgraph[3];
    SCSubgraphRef Subgraph_Min2Sd  = sc.Subgraph[4];

    SCInputRef Input_RthStartTime    = sc.Input[0];
    SCInputRef Input_UseTypicalPrice = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench14: RTH-Anchored VWAP & StdDev Bands";
        sc.StudyDescription = "Computes RTH-anchored VWAP and +/-1 SD, +/-2 SD bands in double precision, resetting at the configured RTH start time each CME trading day.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;

        Subgraph_Vwap.Name = "RTH VWAP";
        Subgraph_Vwap.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_Vwap.LineStyle = LINESTYLE_SOLID;
        Subgraph_Vwap.LineWidth = 2;
        Subgraph_Vwap.PrimaryColor = RGB(255, 220, 80);
        Subgraph_Vwap.DrawZeros = 0;

        Subgraph_Plus1Sd.Name = "+1 SD";
        Subgraph_Plus1Sd.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_Plus1Sd.LineStyle = LINESTYLE_DASH;
        Subgraph_Plus1Sd.LineWidth = 1;
        Subgraph_Plus1Sd.PrimaryColor = RGB(90, 210, 140);
        Subgraph_Plus1Sd.DrawZeros = 0;

        Subgraph_Min1Sd.Name = "-1 SD";
        Subgraph_Min1Sd.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_Min1Sd.LineStyle = LINESTYLE_DASH;
        Subgraph_Min1Sd.LineWidth = 1;
        Subgraph_Min1Sd.PrimaryColor = RGB(230, 110, 110);
        Subgraph_Min1Sd.DrawZeros = 0;

        Subgraph_Plus2Sd.Name = "+2 SD";
        Subgraph_Plus2Sd.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_Plus2Sd.LineStyle = LINESTYLE_DOT;
        Subgraph_Plus2Sd.LineWidth = 1;
        Subgraph_Plus2Sd.PrimaryColor = RGB(70, 180, 255);
        Subgraph_Plus2Sd.DrawZeros = 0;

        Subgraph_Min2Sd.Name = "-2 SD";
        Subgraph_Min2Sd.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_Min2Sd.LineStyle = LINESTYLE_DOT;
        Subgraph_Min2Sd.LineWidth = 1;
        Subgraph_Min2Sd.PrimaryColor = RGB(255, 140, 70);
        Subgraph_Min2Sd.DrawZeros = 0;

        Input_RthStartTime.Name = "RTH Start Time";
        Input_RthStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_UseTypicalPrice.Name = "Use Typical Price (H+L+C)/3";
        Input_UseTypicalPrice.SetYesNo(1);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int rthStartSec = Input_RthStartTime.GetTime();
    const bool useTypical = (Input_UseTypicalPrice.GetYesNo() != 0);

    int startIdx = sc.UpdateStartIndex;
    if (startIdx < 0)
        startIdx = 0;
    if (startIdx >= sc.ArraySize)
        startIdx = sc.ArraySize - 1;

    // Walk back to the beginning of the active RTH anchor so incremental updates
    // stay bit-exact with a full recalculation.
    if (startIdx > 0)
    {
        const int targetDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[startIdx]);
        const int targetTimeSec = sc.BaseDateTimeIn[startIdx].GetTimeInSeconds();
        int daysBackLimit = (targetTimeSec >= rthStartSec) ? 0 : 1;
        int currentWalkDay = targetDay;

        while (startIdx > 0)
        {
            const int prevDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[startIdx - 1]);
            if (prevDay != currentWalkDay)
            {
                if (daysBackLimit == 0)
                    break;
                --daysBackLimit;
                currentWalkDay = prevDay;
            }
            --startIdx;
        }
    }

    int anchoredDay = -1;
    bool anchorActive = false;
    double cumVolume = 0.0;
    double cumPV = 0.0;
    double cumM2 = 0.0;
    double currentVwap = 0.0;

    for (int i = startIdx; i < sc.ArraySize; ++i)
    {
        const SCDateTime& barDt = sc.BaseDateTimeIn[i];
        const int barTradingDay = sc.GetTradingDayDate(barDt);
        const int barTimeSec = barDt.GetTimeInSeconds();

        // Reset all cumulative state at the start of each CME trading day's RTH session.
        if (barTradingDay != anchoredDay && barTimeSec >= rthStartSec)
        {
            anchoredDay = barTradingDay;
            anchorActive = true;
            cumVolume = 0.0;
            cumPV = 0.0;
            cumM2 = 0.0;
            currentVwap = 0.0;
        }

        if (!anchorActive)
        {
            Subgraph_Vwap[i] = 0.0;
            Subgraph_Plus1Sd[i] = 0.0;
            Subgraph_Min1Sd[i] = 0.0;
            Subgraph_Plus2Sd[i] = 0.0;
            Subgraph_Min2Sd[i] = 0.0;
            continue;
        }

        const double price = useTypical
            ? (sc.High[i] + sc.Low[i] + sc.Close[i]) / 3.0
            : sc.Close[i];
        const double vol = sc.Volume[i];

        if (vol > 0.0)
        {
            const double prevVwap = (cumVolume > 0.0) ? currentVwap : price;
            cumVolume += vol;
            cumPV += price * vol;
            currentVwap = cumPV / cumVolume;

            // Volume-weighted online variance accumulation (numerically stable Welford update).
            cumM2 += vol * (price - prevVwap) * (price - currentVwap);
        }

        if (cumVolume > 0.0)
        {
            double variance = cumM2 / cumVolume;
            if (variance < 0.0)
                variance = 0.0;

            const double sd = std::sqrt(variance);

            Subgraph_Vwap[i]    = currentVwap;
            Subgraph_Plus1Sd[i] = currentVwap + sd;
            Subgraph_Min1Sd[i]  = currentVwap - sd;
            Subgraph_Plus2Sd[i] = currentVwap + 2.0 * sd;
            Subgraph_Min2Sd[i]  = currentVwap - 2.0 * sd;
        }
        else
        {
            Subgraph_Vwap[i] = 0.0;
            Subgraph_Plus1Sd[i] = 0.0;
            Subgraph_Min1Sd[i] = 0.0;
            Subgraph_Plus2Sd[i] = 0.0;
            Subgraph_Min2Sd[i] = 0.0;
        }
    }
}
