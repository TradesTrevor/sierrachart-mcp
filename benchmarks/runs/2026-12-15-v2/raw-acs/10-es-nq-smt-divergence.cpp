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
        sc.GraphName = "Cross-Chart ES/NQ Swing SMT Divergence";
        sc.StudyDescription = "Detects bearish and bullish SMT divergences between confirmed swing pivots on the primary chart and a comparison chart.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;

        Subgraph_BearishSmt.Name = "Bearish SMT";
        Subgraph_BearishSmt.DrawStyle = DRAWSTYLE_ARROW_DOWN;
        Subgraph_BearishSmt.PrimaryColor = RGB(255, 70, 70);
        Subgraph_BearishSmt.LineWidth = 3;
        Subgraph_BearishSmt.DrawZeros = false;

        Subgraph_BullishSmt.Name = "Bullish SMT";
        Subgraph_BullishSmt.DrawStyle = DRAWSTYLE_ARROW_UP;
        Subgraph_BullishSmt.PrimaryColor = RGB(0, 220, 120);
        Subgraph_BullishSmt.LineWidth = 3;
        Subgraph_BullishSmt.DrawZeros = false;

        Input_CompChartNumber.Name = "Comparison Chart Number (0 = Disabled)";
        Input_CompChartNumber.SetChartNumber(0);

        Input_PivotLookback.Name = "Pivot Lookback (Bars Each Side)";
        Input_PivotLookback.SetInt(3);
        Input_PivotLookback.SetIntLimits(1, 50);

        return;
    }

    int& LabelLineNumber = sc.GetPersistentInt(10);

    if (sc.LastCallToFunction)
    {
        if (LabelLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, LabelLineNumber);
            LabelLineNumber = 0;
        }
        return;
    }

    const int CompChartNumber = Input_CompChartNumber.GetChartNumber();
    if (CompChartNumber <= 0 || CompChartNumber == sc.ChartNumber)
        return;

    int Lookback = Input_PivotLookback.GetInt();
    if (Lookback < 1)
        Lookback = 1;

    if (sc.ArraySize < (2 * Lookback + 2) || sc.TickSize <= 0.0)
        return;

    SCGraphData CompBaseData;
    sc.GetChartBaseData(CompChartNumber, CompBaseData);
    const int CompArraySize = CompBaseData[SC_HIGH].GetArraySize();
    if (CompArraySize <= 0 || CompBaseData[SC_LOW].GetArraySize() != CompArraySize)
        return;

    int& LastProcessedPivot   = sc.GetPersistentInt(1);
    int& HasPrevSwingHigh     = sc.GetPersistentInt(2);
    int& HasPrevSwingLow      = sc.GetPersistentInt(3);
    int& LastSmtDirection     = sc.GetPersistentInt(4); // 0 = none, 1 = bullish, -1 = bearish
    int& LastSmtBarIndex      = sc.GetPersistentInt(5);

    double& PrevPrimaryHigh   = sc.GetPersistentDouble(1);
    double& PrevCompHigh      = sc.GetPersistentDouble(2);
    double& PrevPrimaryLow    = sc.GetPersistentDouble(3);
    double& PrevCompLow       = sc.GetPersistentDouble(4);
    double& LastSmtPrice      = sc.GetPersistentDouble(5);

    if (sc.IsFullRecalculation)
    {
        LastProcessedPivot = Lookback - 1;
        HasPrevSwingHigh   = 0;
        HasPrevSwingLow    = 0;
        LastSmtDirection   = 0;
        LastSmtBarIndex    = -1;
        PrevPrimaryHigh    = 0.0;
        PrevCompHigh       = 0.0;
        PrevPrimaryLow     = 0.0;
        PrevCompLow        = 0.0;
        LastSmtPrice       = 0.0;

        for (int i = 0; i < sc.ArraySize; ++i)
        {
            Subgraph_BearishSmt[i] = 0.0;
            Subgraph_BullishSmt[i] = 0.0;
        }
    }

    // Only confirm pivots whose right-side confirmation bars are closed
    const int MaxPivotIdx = sc.ArraySize - 2 - Lookback;
    int StartPivotIdx = LastProcessedPivot + 1;
    if (StartPivotIdx < Lookback)
        StartPivotIdx = Lookback;

    for (int PivotIdx = StartPivotIdx; PivotIdx <= MaxPivotIdx; ++PivotIdx)
    {
        const double PivotHigh = sc.High[PivotIdx];
        const double PivotLow  = sc.Low[PivotIdx];

        bool IsSwingHigh = true;
        bool IsSwingLow  = true;

        for (int Offset = 1; Offset <= Lookback; ++Offset)
        {
            if (sc.High[PivotIdx - Offset] >= PivotHigh || sc.High[PivotIdx + Offset] > PivotHigh)
                IsSwingHigh = false;

            if (sc.Low[PivotIdx - Offset] <= PivotLow || sc.Low[PivotIdx + Offset] < PivotLow)
                IsSwingLow = false;

            if (!IsSwingHigh && !IsSwingLow)
                break;
        }

        if (IsSwingHigh || IsSwingLow)
        {
            const int CompIdx = sc.GetNearestMatchForDateTimeIndex(CompChartNumber, PivotIdx);
            if (CompIdx >= 0 && CompIdx < CompArraySize)
            {
                if (IsSwingHigh)
                {
                    const double CompHigh = CompBaseData[SC_HIGH][CompIdx];
                    if (HasPrevSwingHigh != 0)
                    {
                        // Bearish SMT: primary higher swing high vs comparison lower swing high
                        if (PivotHigh > PrevPrimaryHigh && CompHigh < PrevCompHigh)
                        {
                            Subgraph_BearishSmt[PivotIdx] = PivotHigh + 2.0 * sc.TickSize;
                            LastSmtDirection = -1;
                            LastSmtBarIndex  = PivotIdx;
                            LastSmtPrice     = PivotHigh;
                        }
                    }

                    PrevPrimaryHigh  = PivotHigh;
                    PrevCompHigh     = CompHigh;
                    HasPrevSwingHigh = 1;
                }

                if (IsSwingLow)
                {
                    const double CompLow = CompBaseData[SC_LOW][CompIdx];
                    if (HasPrevSwingLow != 0)
                    {
                        // Bullish SMT: primary lower swing low vs comparison higher swing low
                        if (PivotLow < PrevPrimaryLow && CompLow > PrevCompLow)
                        {
                            Subgraph_BullishSmt[PivotIdx] = PivotLow - 2.0 * sc.TickSize;
                            LastSmtDirection = 1;
                            LastSmtBarIndex  = PivotIdx;
                            LastSmtPrice     = PivotLow;
                        }
                    }

                    PrevPrimaryLow  = PivotLow;
                    PrevCompLow     = CompLow;
                    HasPrevSwingLow = 1;
                }
            }
        }

        LastProcessedPivot = PivotIdx;
    }

    // Render pure-ASCII on-chart status label for latest SMT signal
    if (sc.HideStudy)
    {
        if (LabelLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, LabelLineNumber);
            LabelLineNumber = 0;
        }
        return;
    }

    SCString LabelText;
    uint32_t LabelColor = RGB(200, 200, 200);

    if (LastSmtDirection < 0)
    {
        LabelText.Format("SMT [Chart %d]: BEARISH @ %.2f (Bar %d)", CompChartNumber, LastSmtPrice, LastSmtBarIndex);
        LabelColor = RGB(255, 90, 90);
    }
    else if (LastSmtDirection > 0)
    {
        LabelText.Format("SMT [Chart %d]: BULLISH @ %.2f (Bar %d)", CompChartNumber, LastSmtPrice, LastSmtBarIndex);
        LabelColor = RGB(80, 230, 130);
    }
    else
    {
        LabelText.Format("SMT [Chart %d]: NONE", CompChartNumber);
    }

    s_UseTool Tool;
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.Region = sc.GraphRegion;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginDateTime = SCDateTime(2, 0);
    Tool.BeginValue = 94.0;
    Tool.Color = LabelColor;
    Tool.FontBackColor = RGB(20, 20, 24);
    Tool.TransparentLabelBackground = 0;
    Tool.FontFace = "Consolas";
    Tool.FontSize = 9;
    Tool.FontBold = 1;
    Tool.Text = LabelText;

    if (LabelLineNumber != 0)
        Tool.LineNumber = LabelLineNumber;

    if (sc.UseTool(Tool) > 0)
        LabelLineNumber = Tool.LineNumber;
}
