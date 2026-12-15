#include "sierrachart.h"

#include <algorithm>
#include <cmath>
#include <vector>

SCDLLName("Bench_CrossChartAtr")

SCSFExport scsf_BenchCrossChartAtr(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_Atr = sc.Subgraph[0];

    SCInputRef Input_SourceChartNumber = sc.Input[0];
    SCInputRef Input_AtrLength = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench Cross-Chart Wilder ATR";
        sc.AutoLoop = 0;
        sc.GraphRegion = 1;

        Subgraph_Atr.Name = "Cross-Chart Wilder ATR";
        Subgraph_Atr.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_Atr.PrimaryColor = RGB(255, 165, 60);
        Subgraph_Atr.LineWidth = 2;

        Input_SourceChartNumber.Name = "Source Chart Number (0 = Disabled)";
        Input_SourceChartNumber.SetInt(0);
        Input_SourceChartNumber.SetIntLimits(0, 10000);

        Input_AtrLength.Name = "ATR Length";
        Input_AtrLength.SetInt(14);
        Input_AtrLength.SetIntLimits(1, 500);

        return;
    }

    const int SourceChartNumber = Input_SourceChartNumber.GetInt();
    if (SourceChartNumber <= 0)
        return;

    if (sc.ArraySize <= 0)
        return;

    SCGraphData SourceBaseData;
    sc.GetChartBaseData(SourceChartNumber, SourceBaseData);

    SCDateTimeArray SourceDateTimes;
    sc.GetChartDateTimeArray(SourceChartNumber, SourceDateTimes);

    const int SourceSize = (std::min)(
        SourceBaseData[SC_LAST].GetArraySize(),
        SourceDateTimes.GetArraySize()
    );
    if (SourceSize <= 0)
        return;

    // Clamp rightmost usable source bar to sc.GetCurrentDateTime() for Chart Replay safety.
    const SCDateTime CurrentDateTime = sc.GetCurrentDateTime();
    int MaxSourceIdx = SourceSize - 1;
    while (MaxSourceIdx >= 0 && SourceDateTimes[MaxSourceIdx] > CurrentDateTime)
    {
        --MaxSourceIdx;
    }
    if (MaxSourceIdx < 0)
        return;

    const int AtrLength = (std::max)(1, Input_AtrLength.GetInt());
    const int UsableCount = MaxSourceIdx + 1;

    std::vector<double> SourceAtr(static_cast<size_t>(UsableCount), 0.0);
    double SumTr = 0.0;
    double RunningAtr = 0.0;

    for (int k = 0; k < UsableCount; ++k)
    {
        const double High = static_cast<double>(SourceBaseData[SC_HIGH][k]);
        const double Low = static_cast<double>(SourceBaseData[SC_LOW][k]);

        double TrueRange = High - Low;
        if (k > 0)
        {
            const double PrevClose = static_cast<double>(SourceBaseData[SC_LAST][k - 1]);
            const double TrHighClose = std::fabs(High - PrevClose);
            const double TrLowClose = std::fabs(Low - PrevClose);
            TrueRange = (std::max)(TrueRange, (std::max)(TrHighClose, TrLowClose));
        }

        if (k < AtrLength)
        {
            SumTr += TrueRange;
            if (k == AtrLength - 1)
            {
                RunningAtr = SumTr / static_cast<double>(AtrLength);
                SourceAtr[static_cast<size_t>(k)] = RunningAtr;
            }
        }
        else
        {
            RunningAtr = ((RunningAtr * static_cast<double>(AtrLength - 1)) + TrueRange)
                / static_cast<double>(AtrLength);
            SourceAtr[static_cast<size_t>(k)] = RunningAtr;
        }
    }

    int SrcIdx = 0;
    for (int i = 0; i < sc.ArraySize; ++i)
    {
        const SCDateTime BarTime = sc.BaseDateTimeIn[i];
        const SCDateTime ClampedTime = (BarTime <= CurrentDateTime) ? BarTime : CurrentDateTime;

        if (ClampedTime < SourceDateTimes[0])
        {
            Subgraph_Atr[i] = 0.0f;
            continue;
        }

        while (SrcIdx + 1 <= MaxSourceIdx && SourceDateTimes[SrcIdx + 1] <= ClampedTime)
        {
            ++SrcIdx;
        }

        Subgraph_Atr[i] = static_cast<float>(SourceAtr[static_cast<size_t>(SrcIdx)]);
    }
}
