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
        sc.GraphName        = "Bench10 Cross-Chart ES/NQ SMT Divergence";
        sc.StudyDescription = "Detects bearish and bullish swing-pivot SMT divergences against a comparison chart.";
        sc.AutoLoop         = 0;
        sc.GraphRegion      = 0;
        sc.ValueFormat      = VALUEFORMAT_INHERITED;

        Subgraph_BearishSmt.Name         = "Bearish SMT";
        Subgraph_BearishSmt.DrawStyle    = DRAWSTYLE_ARROW_DOWN;
        Subgraph_BearishSmt.PrimaryColor = RGB(255, 65, 65);
        Subgraph_BearishSmt.LineWidth    = 3;
        Subgraph_BearishSmt.DrawZeros    = false;

        Subgraph_BullishSmt.Name         = "Bullish SMT";
        Subgraph_BullishSmt.DrawStyle    = DRAWSTYLE_ARROW_UP;
        Subgraph_BullishSmt.PrimaryColor = RGB(40, 220, 110);
        Subgraph_BullishSmt.LineWidth    = 3;
        Subgraph_BullishSmt.DrawZeros    = false;

        Input_CompChartNumber.Name = "Comparison Chart Number (0 = Disabled)";
        Input_CompChartNumber.SetChartNumber(0);

        Input_PivotLookback.Name = "Pivot Lookback (Bars Each Side)";
        Input_PivotLookback.SetInt(3);
        Input_PivotLookback.SetIntLimits(1, 50);

        return;
    }

    const int CompChartNumber = Input_CompChartNumber.GetChartNumber();
    if (CompChartNumber <= 0 || CompChartNumber == sc.ChartNumber)
        return;

    const int Lookback = Input_PivotLookback.GetInt();
    if (Lookback < 1 || sc.ArraySize < (2 * Lookback + 1))
        return;

    SCGraphData CompBaseData;
    sc.GetChartBaseData(CompChartNumber, CompBaseData);
    const int CompHighSize = CompBaseData[SC_HIGH].GetArraySize();
    const int CompLowSize  = CompBaseData[SC_LOW].GetArraySize();
    if (CompHighSize <= 0 || CompLowSize <= 0)
        return;

    // Persistent swing state for incremental updates
    int&    r_HasPrevHigh        = sc.GetPersistentInt(1);
    int&    r_HasPrevLow         = sc.GetPersistentInt(2);
    int&    r_LastHighPivotIndex = sc.GetPersistentInt(3);
    int&    r_LastLowPivotIndex  = sc.GetPersistentInt(4);
    int&    r_LabelLineNumber    = sc.GetPersistentInt(5);
    double& r_PrevPrimaryHigh    = sc.GetPersistentDouble(1);
    double& r_PrevCompHigh       = sc.GetPersistentDouble(2);
    double& r_PrevPrimaryLow     = sc.GetPersistentDouble(3);
    double& r_PrevCompLow        = sc.GetPersistentDouble(4);

    if (sc.UpdateStartIndex == 0 || sc.IsFullRecalculation)
    {
        r_HasPrevHigh        = 0;
        r_HasPrevLow         = 0;
        r_LastHighPivotIndex = -1;
        r_LastLowPivotIndex  = -1;
        r_PrevPrimaryHigh    = 0.0;
        r_PrevCompHigh       = 0.0;
        r_PrevPrimaryLow     = 0.0;
        r_PrevCompLow        = 0.0;

        for (int i = 0; i < sc.ArraySize; ++i)
        {
            Subgraph_BearishSmt[i] = 0.0;
            Subgraph_BullishSmt[i] = 0.0;
        }
    }

    int StartBar = sc.UpdateStartIndex;
    if (StartBar < 2 * Lookback)
        StartBar = 2 * Lookback;

    bool   FoundLatestSignal  = false;
    bool   LatestIsBearish    = false;
    int    LatestSignalPivot  = -1;
    double LatestSignalPrice  = 0.0;

    // Stop at sc.ArraySize - 2 as the confirmation bar so the rightmost confirmation bar is closed
    const int LastConfirmBar = sc.ArraySize - 2;
    for (int ConfirmBar = StartBar; ConfirmBar <= LastConfirmBar; ++ConfirmBar)
    {
        const int PivotIndex = ConfirmBar - Lookback;
        if (PivotIndex < Lookback)
            continue;

        // Check confirmed swing high on primary chart
        if (PivotIndex > r_LastHighPivotIndex)
        {
            const double CandidateHigh = sc.High[PivotIndex];
            bool IsSwingHigh = true;

            for (int Offset = 1; Offset <= Lookback; ++Offset)
            {
                if (sc.High[PivotIndex - Offset] > CandidateHigh || sc.High[PivotIndex + Offset] >= CandidateHigh)
                {
                    IsSwingHigh = false;
                    break;
                }
            }

            if (IsSwingHigh)
            {
                const int CompPivotIdx = sc.GetNearestMatchForDateTimeIndex(CompChartNumber, PivotIndex);
                if (CompPivotIdx >= 0 && CompPivotIdx < CompHighSize)
                {
                    int CompStart = CompPivotIdx - Lookback;
                    int CompEnd   = CompPivotIdx + Lookback;
                    if (CompStart < 0)
                        CompStart = 0;
                    if (CompEnd >= CompHighSize)
                        CompEnd = CompHighSize - 1;

                    double CompSwingHigh = CompBaseData[SC_HIGH][CompStart];
                    for (int k = CompStart + 1; k <= CompEnd; ++k)
                    {
                        if (CompBaseData[SC_HIGH][k] > CompSwingHigh)
                            CompSwingHigh = CompBaseData[SC_HIGH][k];
                    }

                    if (r_HasPrevHigh != 0)
                    {
                        // Bearish SMT: primary makes a higher swing high while comparison makes a lower swing high
                        if (CandidateHigh > r_PrevPrimaryHigh && CompSwingHigh < r_PrevCompHigh)
                        {
                            const double MarkerPrice = CandidateHigh + (2.0 * sc.TickSize);
                            Subgraph_BearishSmt[PivotIndex] = MarkerPrice;
                            FoundLatestSignal = true;
                            LatestIsBearish   = true;
                            LatestSignalPivot = PivotIndex;
                            LatestSignalPrice = MarkerPrice;
                        }
                    }

                    r_HasPrevHigh        = 1;
                    r_LastHighPivotIndex = PivotIndex;
                    r_PrevPrimaryHigh    = CandidateHigh;
                    r_PrevCompHigh       = CompSwingHigh;
                }
            }
        }

        // Check confirmed swing low on primary chart
        if (PivotIndex > r_LastLowPivotIndex)
        {
            const double CandidateLow = sc.Low[PivotIndex];
            bool IsSwingLow = true;

            for (int Offset = 1; Offset <= Lookback; ++Offset)
            {
                if (sc.Low[PivotIndex - Offset] < CandidateLow || sc.Low[PivotIndex + Offset] <= CandidateLow)
                {
                    IsSwingLow = false;
                    break;
                }
            }

            if (IsSwingLow)
            {
                const int CompPivotIdx = sc.GetNearestMatchForDateTimeIndex(CompChartNumber, PivotIndex);
                if (CompPivotIdx >= 0 && CompPivotIdx < CompLowSize)
                {
                    int CompStart = CompPivotIdx - Lookback;
                    int CompEnd   = CompPivotIdx + Lookback;
                    if (CompStart < 0)
                        CompStart = 0;
                    if (CompEnd >= CompLowSize)
                        CompEnd = CompLowSize - 1;

                    double CompSwingLow = CompBaseData[SC_LOW][CompStart];
                    for (int k = CompStart + 1; k <= CompEnd; ++k)
                    {
                        if (CompBaseData[SC_LOW][k] < CompSwingLow)
                            CompSwingLow = CompBaseData[SC_LOW][k];
                    }

                    if (r_HasPrevLow != 0)
                    {
                        // Bullish SMT: primary makes a lower swing low while comparison makes a higher swing low
                        if (CandidateLow < r_PrevPrimaryLow && CompSwingLow > r_PrevCompLow)
                        {
                            const double MarkerPrice = CandidateLow - (2.0 * sc.TickSize);
                            Subgraph_BullishSmt[PivotIndex] = MarkerPrice;
                            FoundLatestSignal = true;
                            LatestIsBearish   = false;
                            LatestSignalPivot = PivotIndex;
                            LatestSignalPrice = MarkerPrice;
                        }
                    }

                    r_HasPrevLow        = 1;
                    r_LastLowPivotIndex = PivotIndex;
                    r_PrevPrimaryLow    = CandidateLow;
                    r_PrevCompLow       = CompSwingLow;
                }
            }
        }
    }

    // Draw pure-ASCII text label for the most recent SMT divergence signal
    if (FoundLatestSignal && LatestSignalPivot >= 0)
    {
        s_UseTool TextTool;
        TextTool.Clear();
        TextTool.ChartNumber     = sc.ChartNumber;
        TextTool.Region          = sc.GraphRegion;
        TextTool.DrawingType     = DRAWING_TEXT;
        TextTool.AddMethod       = UTAM_ADD_OR_ADJUST;
        if (r_LabelLineNumber != 0)
            TextTool.LineNumber = r_LabelLineNumber;
        TextTool.BeginIndex      = LatestSignalPivot;
        TextTool.BeginValue      = LatestSignalPrice;
        TextTool.FontSize        = 9;
        TextTool.FontBold        = 1;
        TextTool.Color           = LatestIsBearish ? RGB(255, 90, 90) : RGB(80, 235, 130);
        TextTool.TextAlignment   = LatestIsBearish ? (DT_CENTER | DT_BOTTOM) : (DT_CENTER | DT_TOP);
        TextTool.Text.Format("%s SMT (vs C%d)", LatestIsBearish ? "BEAR" : "BULL", CompChartNumber);

        sc.UseTool(TextTool);
        r_LabelLineNumber = TextTool.LineNumber;
    }
}
