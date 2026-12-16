#include "sierrachart.h"

SCDLLName("Bench10_SmtDivergence")

SCSFExport scsf_Bench10SmtDivergence(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_BearishSmt = sc.Subgraph[0];
    SCSubgraphRef Subgraph_BullishSmt = sc.Subgraph[1];

    SCInputRef Input_CompChartNumber = sc.Input[0];
    SCInputRef Input_PivotLookback   = sc.Input[1];

    if (sc.SetDefaults)
    {
        sc.GraphName   = "Cross-Chart ES/NQ Swing SMT Divergence";
        sc.GraphRegion = 0;
        sc.AutoLoop    = 0;

        Subgraph_BearishSmt.Name         = "Bearish SMT";
        Subgraph_BearishSmt.DrawStyle    = DRAWSTYLE_ARROWDOWN;
        Subgraph_BearishSmt.PrimaryColor = RGB(255, 64, 64);
        Subgraph_BearishSmt.LineWidth    = 3;
        Subgraph_BearishSmt.DrawZeros    = false;

        Subgraph_BullishSmt.Name         = "Bullish SMT";
        Subgraph_BullishSmt.DrawStyle    = DRAWSTYLE_ARROWUP;
        Subgraph_BullishSmt.PrimaryColor = RGB(0, 220, 120);
        Subgraph_BullishSmt.LineWidth    = 3;
        Subgraph_BullishSmt.DrawZeros    = false;

        Input_CompChartNumber.Name = "Comparison Chart Number (0 = Disabled)";
        Input_CompChartNumber.SetChartNumber(0);

        Input_PivotLookback.Name = "Pivot Lookback";
        Input_PivotLookback.SetInt(3);
        Input_PivotLookback.SetIntLimits(1, 50);

        return;
    }

    const int labelLineNumber = 710100;

    // Guard against disabled comparison chart (0)
    const int compChartNum = Input_CompChartNumber.GetChartNumber();
    if (compChartNum <= 0)
        return;

    int lookback = Input_PivotLookback.GetInt();
    if (lookback < 1)
        lookback = 1;

    if (sc.ArraySize < (2 * lookback + 2) || sc.TickSize <= 0.0)
        return;

    // Read comparison chart base data
    SCGraphData compBaseData;
    sc.GetChartBaseData(compChartNum, compBaseData);

    const int compSize = compBaseData[SC_HIGH].GetArraySize();
    if (compSize <= 0 || compBaseData[SC_LOW].GetArraySize() != compSize)
        return;

    // Persistent state for confirmed swings and latest SMT label
    int& lastConfirmedBar    = sc.GetPersistentInt(1);
    int& hasPrevSwingHigh    = sc.GetPersistentInt(2);
    int& hasPrevSwingLow     = sc.GetPersistentInt(3);
    int& lastSmtDirection    = sc.GetPersistentInt(4); // 1 = Bullish, -1 = Bearish, 0 = None
    int& lastSmtPivotBar     = sc.GetPersistentInt(5);

    double& prevPrimHigh     = sc.GetPersistentDouble(1);
    double& prevCompHigh     = sc.GetPersistentDouble(2);
    double& prevPrimLow      = sc.GetPersistentDouble(3);
    double& prevCompLow      = sc.GetPersistentDouble(4);
    double& lastSmtPrice     = sc.GetPersistentDouble(5);

    if (sc.IsFullRecalculation || sc.UpdateStartIndex == 0)
    {
        lastConfirmedBar = -1;
        hasPrevSwingHigh = 0;
        hasPrevSwingLow  = 0;
        lastSmtDirection = 0;
        lastSmtPivotBar  = -1;
        prevPrimHigh     = 0.0;
        prevCompHigh     = 0.0;
        prevPrimLow      = 0.0;
        prevCompLow      = 0.0;
        lastSmtPrice     = 0.0;

        for (int i = 0; i < sc.ArraySize; ++i)
        {
            Subgraph_BearishSmt[i] = 0.0f;
            Subgraph_BullishSmt[i] = 0.0f;
        }
    }

    // Only confirm pivots whose right-hand lookback bars are closed (up to ArraySize - 2)
    const int maxConfirmBar = sc.ArraySize - 2;
    int startConfirmBar = (lastConfirmedBar >= 2 * lookback) ? (lastConfirmedBar + 1) : (2 * lookback);
    if (startConfirmBar < 2 * lookback)
        startConfirmBar = 2 * lookback;

    for (int confirmBar = startConfirmBar; confirmBar <= maxConfirmBar; ++confirmBar)
    {
        const int pivotIdx = confirmBar - lookback;
        const double pivotHigh = static_cast<double>(sc.High[pivotIdx]);
        const double pivotLow  = static_cast<double>(sc.Low[pivotIdx]);

        bool isSwingHigh = true;
        bool isSwingLow  = true;

        for (int k = pivotIdx - lookback; k <= pivotIdx + lookback; ++k)
        {
            if (k == pivotIdx)
                continue;

            const double barHigh = static_cast<double>(sc.High[k]);
            const double barLow  = static_cast<double>(sc.Low[k]);

            if (k < pivotIdx)
            {
                if (barHigh >= pivotHigh)
                    isSwingHigh = false;
                if (barLow <= pivotLow)
                    isSwingLow = false;
            }
            else
            {
                if (barHigh > pivotHigh)
                    isSwingHigh = false;
                if (barLow < pivotLow)
                    isSwingLow = false;
            }

            if (!isSwingHigh && !isSwingLow)
                break;
        }

        if (isSwingHigh || isSwingLow)
        {
            const int compPivotIdx = sc.GetNearestMatchForDateTimeIndex(compChartNum, pivotIdx);
            if (compPivotIdx >= 0 && compPivotIdx < compSize)
            {
                int compConfirmIdx = sc.GetNearestMatchForDateTimeIndex(compChartNum, confirmBar);
                if (compConfirmIdx < compPivotIdx)
                    compConfirmIdx = compPivotIdx;
                if (compConfirmIdx >= compSize)
                    compConfirmIdx = compSize - 1;

                int winStart = compPivotIdx - lookback;
                if (winStart < 0)
                    winStart = 0;

                int winEnd = compPivotIdx + lookback;
                if (winEnd > compConfirmIdx)
                    winEnd = compConfirmIdx;
                if (winEnd >= compSize)
                    winEnd = compSize - 1;

                if (isSwingHigh)
                {
                    double compSwingHigh = static_cast<double>(compBaseData[SC_HIGH][compPivotIdx]);
                    for (int c = winStart; c <= winEnd; ++c)
                    {
                        const double ch = static_cast<double>(compBaseData[SC_HIGH][c]);
                        if (ch > compSwingHigh)
                            compSwingHigh = ch;
                    }

                    // Bearish SMT: primary higher swing high vs comparison lower swing high
                    if (hasPrevSwingHigh && pivotHigh > prevPrimHigh && compSwingHigh < prevCompHigh)
                    {
                        const double markerPrice = pivotHigh + 2.0 * sc.TickSize;
                        Subgraph_BearishSmt[pivotIdx] = static_cast<float>(markerPrice);
                        lastSmtDirection = -1;
                        lastSmtPivotBar  = pivotIdx;
                        lastSmtPrice     = markerPrice;
                    }

                    prevPrimHigh     = pivotHigh;
                    prevCompHigh     = compSwingHigh;
                    hasPrevSwingHigh = 1;
                }

                if (isSwingLow)
                {
                    double compSwingLow = static_cast<double>(compBaseData[SC_LOW][compPivotIdx]);
                    for (int c = winStart; c <= winEnd; ++c)
                    {
                        const double cl = static_cast<double>(compBaseData[SC_LOW][c]);
                        if (cl < compSwingLow)
                            compSwingLow = cl;
                    }

                    // Bullish SMT: primary lower swing low vs comparison higher swing low
                    if (hasPrevSwingLow && pivotLow < prevPrimLow && compSwingLow > prevCompLow)
                    {
                        const double markerPrice = pivotLow - 2.0 * sc.TickSize;
                        Subgraph_BullishSmt[pivotIdx] = static_cast<float>(markerPrice);
                        lastSmtDirection = 1;
                        lastSmtPivotBar  = pivotIdx;
                        lastSmtPrice     = markerPrice;
                    }

                    prevPrimLow     = pivotLow;
                    prevCompLow     = compSwingLow;
                    hasPrevSwingLow = 1;
                }
            }
        }

        lastConfirmedBar = confirmBar;
    }

    // Draw pure-ASCII text label for the latest detected SMT divergence
    if (lastSmtDirection != 0 && lastSmtPivotBar >= 0 && lastSmtPivotBar < sc.ArraySize)
    {
        s_UseTool label;
        label.Clear();
        label.ChartNumber   = sc.ChartNumber;
        label.DrawingType   = DRAWING_TEXT;
        label.Region        = sc.GraphRegion;
        label.LineNumber    = labelLineNumber;
        label.AddMethod     = UTAM_ADD_OR_ADJUST;
        label.BeginIndex    = lastSmtPivotBar;
        label.BeginValue    = (lastSmtDirection > 0)
                                ? (lastSmtPrice - 2.0 * sc.TickSize)
                                : (lastSmtPrice + 2.0 * sc.TickSize);
        label.Color         = (lastSmtDirection > 0) ? RGB(0, 220, 120) : RGB(255, 64, 64);
        label.FontBackColor = RGB(20, 20, 24);
        label.FontSize      = 9;
        label.FontBold      = 1;
        label.TextAlignment = (lastSmtDirection > 0) ? (DT_CENTER | DT_TOP) : (DT_CENTER | DT_BOTTOM);
        label.Text          = (lastSmtDirection > 0) ? "BULL SMT" : "BEAR SMT";
        sc.UseTool(label);
    }
    else
    {
        sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, labelLineNumber);
    }
}
