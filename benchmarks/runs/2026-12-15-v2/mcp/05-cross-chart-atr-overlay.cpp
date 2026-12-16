#include "sierrachart.h"
#include <algorithm>
#include <cmath>
#include <vector>

SCDLLName("Bench05_CrossChartAtr")

namespace
{
    int FindLastSourceBarAtOrBefore(
        const SCDateTimeArray& sourceDateTimes,
        int maxAllowedSourceIndex,
        const SCDateTime& targetDateTime)
    {
        if (maxAllowedSourceIndex < 0)
        {
            return -1;
        }

        if (sourceDateTimes[0] > targetDateTime)
        {
            return -1;
        }

        if (sourceDateTimes[maxAllowedSourceIndex] <= targetDateTime)
        {
            return maxAllowedSourceIndex;
        }

        int lo = 0;
        int hi = maxAllowedSourceIndex;
        int best = 0;

        while (lo <= hi)
        {
            const int mid = lo + (hi - lo) / 2;
            if (sourceDateTimes[mid] <= targetDateTime)
            {
                best = mid;
                lo = mid + 1;
            }
            else
            {
                hi = mid - 1;
            }
        }

        return best;
    }
}

SCSFExport scsf_Bench05CrossChartAtr(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Atr = sc.Subgraph[0];

    SCInputRef Input_SourceChartNumber = sc.Input[0];
    SCInputRef Input_AtrLength         = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench05 Replay-Safe Cross-Chart Wilder ATR";
        sc.StudyDescription = "Reads OHLC and timestamps from a source chart, clamps to the active chart/replay clock to prevent future leakage, and plots Wilder's ATR in double precision.";
        sc.GraphRegion = 1;
        sc.AutoLoop = 0;

        Subgraph_Atr.Name = "Source Chart Wilder ATR";
        Subgraph_Atr.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Atr.PrimaryColor = RGB(255, 165, 0);
        Subgraph_Atr.LineWidth = 2;
        Subgraph_Atr.DrawZeros = false;

        Input_SourceChartNumber.Name = "Source Chart Number (0 = Disabled)";
        Input_SourceChartNumber.SetChartNumber(0);

        Input_AtrLength.Name = "Wilder ATR Length";
        Input_AtrLength.SetInt(14);
        Input_AtrLength.SetIntLimits(1, 500);

        return;
    }

    if (sc.ArraySize <= 0)
    {
        return;
    }

    // 1) Guard against Source Chart Number <= 0 (never call cross-chart APIs with chart 0)
    const int sourceChartNumber = Input_SourceChartNumber.GetChartNumber();
    if (sourceChartNumber <= 0)
    {
        for (int i = sc.UpdateStartIndex; i < sc.ArraySize; ++i)
        {
            Subgraph_Atr[i] = 0.0;
        }
        return;
    }

    const int atrLength = (std::max)(1, Input_AtrLength.GetInt());

    // 2) Read source chart base data and timestamps
    SCGraphData SourceBaseData;
    SCDateTimeArray SourceDateTimes;
    sc.GetChartBaseData(sourceChartNumber, SourceBaseData);
    sc.GetChartDateTimeArray(sourceChartNumber, SourceDateTimes);

    const int sourceDataSize = SourceBaseData[SC_HIGH].GetArraySize();
    const int sourceTimeSize = SourceDateTimes.GetArraySize();
    const int sourceSize = (std::min)(sourceDataSize, sourceTimeSize);

    if (sourceSize <= 0)
    {
        for (int i = sc.UpdateStartIndex; i < sc.ArraySize; ++i)
        {
            Subgraph_Atr[i] = 0.0;
        }
        return;
    }

    // Clamp rightmost included source bar to current chart / replay clock
    // so single-chart Chart Replay never leaks future bars from a live source chart.
    const SCDateTime activeClock = sc.IsReplayRunning()
        ? sc.CurrentDateTimeForReplay
        : sc.GetCurrentDateTime();

    const int maxAllowedSourceIndex = FindLastSourceBarAtOrBefore(SourceDateTimes, sourceSize - 1, activeClock);
    if (maxAllowedSourceIndex < 0)
    {
        for (int i = sc.UpdateStartIndex; i < sc.ArraySize; ++i)
        {
            Subgraph_Atr[i] = 0.0;
        }
        return;
    }

    // 3) Compute Wilder's ATR on the clamped source series in double precision
    const int usableCount = maxAllowedSourceIndex + 1;
    std::vector<double> sourceAtr(static_cast<size_t>(usableCount), 0.0);

    double trSum = 0.0;
    double prevAtr = 0.0;

    for (int k = 0; k <= maxAllowedSourceIndex; ++k)
    {
        const double high = static_cast<double>(SourceBaseData[SC_HIGH][k]);
        const double low  = static_cast<double>(SourceBaseData[SC_LOW][k]);

        double tr = high - low;
        if (k > 0)
        {
            const double prevClose = static_cast<double>(SourceBaseData[SC_LAST][k - 1]);
            const double hl = high - low;
            const double hc = std::fabs(high - prevClose);
            const double lc = std::fabs(low - prevClose);
            tr = (std::max)(hl, (std::max)(hc, lc));
        }
        if (tr < 0.0)
        {
            tr = 0.0;
        }

        if (k < atrLength)
        {
            trSum += tr;
            if (k == atrLength - 1)
            {
                prevAtr = trSum / static_cast<double>(atrLength);
                sourceAtr[static_cast<size_t>(k)] = prevAtr;
            }
        }
        else
        {
            prevAtr = ((prevAtr * static_cast<double>(atrLength - 1)) + tr) / static_cast<double>(atrLength);
            sourceAtr[static_cast<size_t>(k)] = prevAtr;
        }
    }

    // Map clamped source ATR onto destination chart bars
    const int startIdx = sc.IsFullRecalculation ? 0 : sc.UpdateStartIndex;
    for (int i = startIdx; i < sc.ArraySize; ++i)
    {
        SCDateTime barTime = sc.BaseDateTimeIn[i];
        if (barTime > activeClock)
        {
            barTime = activeClock;
        }

        const int srcIdx = FindLastSourceBarAtOrBefore(SourceDateTimes, maxAllowedSourceIndex, barTime);
        if (srcIdx >= atrLength - 1)
        {
            Subgraph_Atr[i] = sourceAtr[static_cast<size_t>(srcIdx)];
        }
        else
        {
            Subgraph_Atr[i] = 0.0;
        }
    }
}
