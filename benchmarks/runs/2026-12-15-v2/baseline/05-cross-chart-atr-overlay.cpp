#include "sierrachart.h"
#include <cmath>
#include <vector>

SCDLLName("Bench05_CrossChartAtr")

SCSFExport scsf_Bench05CrossChartAtr(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Atr = sc.Subgraph[0];

    SCInputRef Input_SourceChartNumber = sc.Input[0];
    SCInputRef Input_AtrLength = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Cross-Chart 1m Wilder ATR";
        sc.StudyDescription = "Replay-safe cross-chart Wilder ATR clamped to the current chart/replay clock.";
        sc.GraphRegion = 1;
        sc.AutoLoop = 0;

        Subgraph_Atr.Name = "Source Wilder ATR";
        Subgraph_Atr.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Atr.PrimaryColor = RGB(255, 180, 0);
        Subgraph_Atr.LineWidth = 2;
        Subgraph_Atr.DrawZeros = false;

        Input_SourceChartNumber.Name = "Source Chart Number (0 = Disabled)";
        Input_SourceChartNumber.SetChartNumber(0);

        Input_AtrLength.Name = "ATR Length";
        Input_AtrLength.SetInt(14);
        Input_AtrLength.SetIntLimits(1, 500);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int sourceChartNumber = Input_SourceChartNumber.GetChartNumber();
    if (sourceChartNumber <= 0)
        return;

    const int atrLength = Input_AtrLength.GetInt();
    if (atrLength <= 0)
        return;

    // Fetch source chart base data and timestamps only after confirming sourceChartNumber > 0
    SCGraphData SourceBaseData;
    sc.GetChartBaseData(sourceChartNumber, SourceBaseData);

    SCDateTimeArray SourceDateTime;
    sc.GetChartDateTimeArray(sourceChartNumber, SourceDateTime);

    const int highSize = SourceBaseData[SC_HIGH].GetArraySize();
    const int lowSize = SourceBaseData[SC_LOW].GetArraySize();
    const int closeSize = SourceBaseData[SC_LAST].GetArraySize();
    const int dtSize = SourceDateTime.GetArraySize();

    int validSrcSize = highSize;
    if (lowSize < validSrcSize)
        validSrcSize = lowSize;
    if (closeSize < validSrcSize)
        validSrcSize = closeSize;
    if (dtSize < validSrcSize)
        validSrcSize = dtSize;

    if (validSrcSize <= 0)
        return;

    // Clamp rightmost included source bar to the current chart / replay clock
    // so single-chart Chart Replay never leaks future bars from a live source chart.
    const SCDateTime clockCutoff = sc.GetCurrentDateTime();
    int maxAllowedSrcIndex = -1;
    for (int s = validSrcSize - 1; s >= 0; --s)
    {
        if (SourceDateTime[s] <= clockCutoff)
        {
            maxAllowedSrcIndex = s;
            break;
        }
    }

    if (maxAllowedSrcIndex < 0)
    {
        for (int i = 0; i < sc.ArraySize; ++i)
            Subgraph_Atr[i] = 0.0f;
        return;
    }

    // Compute Wilder's ATR in double precision up to maxAllowedSrcIndex
    std::vector<double> srcAtr(static_cast<size_t>(maxAllowedSrcIndex + 1), 0.0);
    double trSum = 0.0;
    double wilderAtr = 0.0;

    for (int s = 0; s <= maxAllowedSrcIndex; ++s)
    {
        const double high = static_cast<double>(SourceBaseData[SC_HIGH][s]);
        const double low = static_cast<double>(SourceBaseData[SC_LOW][s]);

        double tr = high - low;
        if (s > 0)
        {
            const double prevClose = static_cast<double>(SourceBaseData[SC_LAST][s - 1]);
            const double hc = std::fabs(high - prevClose);
            const double lc = std::fabs(low - prevClose);
            if (hc > tr)
                tr = hc;
            if (lc > tr)
                tr = lc;
        }

        if (s < atrLength - 1)
        {
            trSum += tr;
            srcAtr[static_cast<size_t>(s)] = 0.0;
        }
        else if (s == atrLength - 1)
        {
            trSum += tr;
            wilderAtr = trSum / static_cast<double>(atrLength);
            srcAtr[static_cast<size_t>(s)] = wilderAtr;
        }
        else
        {
            wilderAtr = ((wilderAtr * static_cast<double>(atrLength - 1)) + tr) / static_cast<double>(atrLength);
            srcAtr[static_cast<size_t>(s)] = wilderAtr;
        }
    }

    // Align clamped source ATR onto destination chart bars without lookahead
    int srcIdx = -1;
    for (int i = 0; i < sc.ArraySize; ++i)
    {
        const SCDateTime barTime = sc.BaseDateTimeIn[i];
        const SCDateTime effectiveTime = (barTime <= clockCutoff) ? barTime : clockCutoff;

        while (srcIdx + 1 <= maxAllowedSrcIndex && SourceDateTime[srcIdx + 1] <= effectiveTime)
            ++srcIdx;

        if (srcIdx >= atrLength - 1)
            Subgraph_Atr[i] = static_cast<float>(srcAtr[static_cast<size_t>(srcIdx)]);
        else
            Subgraph_Atr[i] = 0.0f;
    }
}
