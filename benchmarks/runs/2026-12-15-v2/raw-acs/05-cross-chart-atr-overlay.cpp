#include "sierrachart.h"
#include <algorithm>
#include <cmath>
#include <vector>

SCDLLName("Bench05_CrossChartAtr")

SCSFExport scsf_Bench05CrossChartAtr(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_WilderAtr = sc.Subgraph[0];

    SCInputRef Input_SourceChartNumber = sc.Input[0];
    SCInputRef Input_AtrLength = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Replay-Safe Cross-Chart Wilder ATR";
        sc.StudyDescription = "Computes Wilder ATR on a source chart clamped to the current chart/replay clock.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 1;

        Subgraph_WilderAtr.Name = "Source Wilder ATR";
        Subgraph_WilderAtr.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_WilderAtr.PrimaryColor = RGB(255, 165, 60);
        Subgraph_WilderAtr.LineWidth = 2;
        Subgraph_WilderAtr.DrawZeros = false;

        Input_SourceChartNumber.Name = "Source Chart Number (0 = Disabled)";
        Input_SourceChartNumber.SetChartNumber(0);

        Input_AtrLength.Name = "ATR Length";
        Input_AtrLength.SetInt(14);
        Input_AtrLength.SetIntLimits(1, 500);

        return;
    }

    const int arraySize = sc.ArraySize;
    if (arraySize <= 0)
        return;

    const int sourceChartNumber = Input_SourceChartNumber.GetChartNumber();
    if (sourceChartNumber <= 0)
    {
        for (int i = sc.UpdateStartIndex; i < arraySize; ++i)
            Subgraph_WilderAtr[i] = 0.0;
        return;
    }

    const int atrLength = (std::max)(1, Input_AtrLength.GetInt());

    SCGraphData sourceBaseData;
    sc.GetChartBaseData(sourceChartNumber, sourceBaseData);

    SCDateTimeArray sourceDateTime;
    sc.GetChartDateTimeArray(sourceChartNumber, sourceDateTime);

    const int sourceBarCount = (std::min)(
        sourceDateTime.GetArraySize(),
        (std::min)(
            sourceBaseData[SC_HIGH].GetArraySize(),
            (std::min)(sourceBaseData[SC_LOW].GetArraySize(), sourceBaseData[SC_LAST].GetArraySize())));

    if (sourceBarCount <= 0)
    {
        for (int i = sc.UpdateStartIndex; i < arraySize; ++i)
            Subgraph_WilderAtr[i] = 0.0;
        return;
    }

    // Clamp rightmost included source bar to current chart/replay clock so single-chart
    // Chart Replay never leaks future bars from a live 1-minute source chart.
    const SCDateTime currentClock = sc.GetCurrentDateTime();
    SCDateTime maxAllowedDateTime = currentClock;
    if (sc.IsReplayRunning() && !sc.CurrentDateTimeForReplay.IsUnset())
    {
        maxAllowedDateTime = sc.CurrentDateTimeForReplay;
    }
    else if (maxAllowedDateTime.IsUnset())
    {
        maxAllowedDateTime = sc.BaseDateTimeIn[arraySize - 1];
    }

    // Binary search for the rightmost source bar with sourceDateTime[idx] <= maxAllowedDateTime.
    int maxSourceIndex = -1;
    {
        int lo = 0;
        int hi = sourceBarCount - 1;
        while (lo <= hi)
        {
            const int mid = lo + (hi - lo) / 2;
            if (sourceDateTime[mid] <= maxAllowedDateTime)
            {
                maxSourceIndex = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }
    }

    if (maxSourceIndex < 0)
    {
        for (int i = sc.UpdateStartIndex; i < arraySize; ++i)
            Subgraph_WilderAtr[i] = 0.0;
        return;
    }

    // Compute Wilder's ATR in double precision on source bars [0 .. maxSourceIndex].
    const int includedCount = maxSourceIndex + 1;
    std::vector<double> sourceAtr(static_cast<size_t>(includedCount), 0.0);

    double trSum = 0.0;
    double prevAtr = 0.0;
    const double lengthDouble = static_cast<double>(atrLength);

    for (int k = 0; k <= maxSourceIndex; ++k)
    {
        const double high = static_cast<double>(sourceBaseData[SC_HIGH][k]);
        const double low = static_cast<double>(sourceBaseData[SC_LOW][k]);

        double trueRange = high - low;
        if (k > 0)
        {
            const double prevClose = static_cast<double>(sourceBaseData[SC_LAST][k - 1]);
            const double highPrevClose = std::fabs(high - prevClose);
            const double lowPrevClose = std::fabs(low - prevClose);
            trueRange = (std::max)(trueRange, (std::max)(highPrevClose, lowPrevClose));
        }

        if (k < atrLength)
        {
            trSum += trueRange;
            if (k == atrLength - 1)
            {
                prevAtr = trSum / lengthDouble;
                sourceAtr[static_cast<size_t>(k)] = prevAtr;
            }
        }
        else
        {
            prevAtr = ((prevAtr * (lengthDouble - 1.0)) + trueRange) / lengthDouble;
            sourceAtr[static_cast<size_t>(k)] = prevAtr;
        }
    }

    // Map clamped source Wilder ATR onto calling chart bars without leaking future bars.
    int srcIdx = 0;
    const int startBar = sc.IsFullRecalculation ? 0 : (std::max)(0, sc.UpdateStartIndex);

    // Position srcIdx near the first bar to update.
    if (startBar > 0)
    {
        const SCDateTime targetDt = sc.BaseDateTimeIn[startBar];
        int lo = 0;
        int hi = maxSourceIndex;
        int found = -1;
        while (lo <= hi)
        {
            const int mid = lo + (hi - lo) / 2;
            if (sourceDateTime[mid] <= targetDt)
            {
                found = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }
        srcIdx = (found >= 0) ? found : 0;
    }

    for (int i = startBar; i < arraySize; ++i)
    {
        if (i < arraySize - 1)
        {
            const SCDateTime barStart = sc.BaseDateTimeIn[i];
            const SCDateTime nextBarStart = sc.BaseDateTimeIn[i + 1];

            // Advance while source bar belongs to bar i (strictly before next bar) and <= maxAllowedDateTime.
            while (srcIdx + 1 <= maxSourceIndex)
            {
                const SCDateTime nextSrcDt = sourceDateTime[srcIdx + 1];
                if (nextSrcDt > maxAllowedDateTime)
                    break;
                if (nextBarStart > barStart)
                {
                    if (nextSrcDt < nextBarStart)
                        ++srcIdx;
                    else
                        break;
                }
                else
                {
                    if (nextSrcDt <= barStart)
                        ++srcIdx;
                    else
                        break;
                }
            }

            if (sourceDateTime[srcIdx] <= maxAllowedDateTime
                && ((nextBarStart > barStart && sourceDateTime[srcIdx] < nextBarStart)
                    || (nextBarStart <= barStart && sourceDateTime[srcIdx] <= barStart)))
            {
                Subgraph_WilderAtr[i] = sourceAtr[static_cast<size_t>(srcIdx)];
            }
            else
            {
                Subgraph_WilderAtr[i] = 0.0;
            }
        }
        else
        {
            // Rightmost bar uses the source bar clamped directly to maxAllowedDateTime.
            Subgraph_WilderAtr[i] = sourceAtr[static_cast<size_t>(maxSourceIndex)];
        }
    }
}
