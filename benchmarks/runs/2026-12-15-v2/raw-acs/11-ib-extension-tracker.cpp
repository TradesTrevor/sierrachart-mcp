#include "sierrachart.h"

#include <algorithm>
#include <cfloat>
#include <cmath>

SCDLLName("Bench11_IbExtensions")

SCSFExport scsf_Bench11IbExtensions(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_IBHigh   = sc.Subgraph[0];
    SCSubgraphRef Subgraph_IBLow    = sc.Subgraph[1];
    SCSubgraphRef Subgraph_IBMid    = sc.Subgraph[2];
    SCSubgraphRef Subgraph_IBExtUp  = sc.Subgraph[3];
    SCSubgraphRef Subgraph_IBExtDn  = sc.Subgraph[4];

    SCInputRef Input_IBStartTime    = sc.Input[0];
    SCInputRef Input_IBEndTime      = sc.Input[1];
    SCInputRef Input_RTHEndTime     = sc.Input[2];
    SCInputRef Input_ExtMultiplier  = sc.Input[3];
    SCInputRef Input_ShowLabel      = sc.Input[4];
    SCInputRef Input_LabelHorizPos  = sc.Input[5];
    SCInputRef Input_LabelVertPos   = sc.Input[6];

    if (sc.SetDefaults)
    {
        sc.GraphName = "RTH Initial Balance & Extension Lines";
        sc.StudyDescription = "Tracks CME trading-day Initial Balance (09:30-10:30), plots IB High/Low/Mid and +/-1.5x IB extensions for RTH, and displays an on-chart status label.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.ValueFormat = VALUEFORMAT_INHERITED;

        Subgraph_IBHigh.Name = "IB High";
        Subgraph_IBHigh.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_IBHigh.PrimaryColor = RGB(0, 200, 120);
        Subgraph_IBHigh.LineWidth = 2;
        Subgraph_IBHigh.DrawZeros = 0;

        Subgraph_IBLow.Name = "IB Low";
        Subgraph_IBLow.DrawStyle = DRAWSTYLE_LINE;
        Subgraph_IBLow.PrimaryColor = RGB(220, 70, 70);
        Subgraph_IBLow.LineWidth = 2;
        Subgraph_IBLow.DrawZeros = 0;

        Subgraph_IBMid.Name = "IB Mid";
        Subgraph_IBMid.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_IBMid.PrimaryColor = RGB(180, 180, 180);
        Subgraph_IBMid.LineWidth = 1;
        Subgraph_IBMid.DrawZeros = 0;

        Subgraph_IBExtUp.Name = "+1.5x IB Extension";
        Subgraph_IBExtUp.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_IBExtUp.PrimaryColor = RGB(80, 180, 255);
        Subgraph_IBExtUp.LineWidth = 1;
        Subgraph_IBExtUp.DrawZeros = 0;

        Subgraph_IBExtDn.Name = "-1.5x IB Extension";
        Subgraph_IBExtDn.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_IBExtDn.PrimaryColor = RGB(255, 160, 60);
        Subgraph_IBExtDn.LineWidth = 1;
        Subgraph_IBExtDn.DrawZeros = 0;

        Input_IBStartTime.Name = "IB Start Time";
        Input_IBStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_IBEndTime.Name = "IB End Time";
        Input_IBEndTime.SetTime(SCDateTime::HMSToTime(10, 30, 0));

        Input_RTHEndTime.Name = "RTH End Time";
        Input_RTHEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        Input_ExtMultiplier.Name = "IB Extension Multiplier";
        Input_ExtMultiplier.SetFloat(1.5f);
        Input_ExtMultiplier.SetFloatLimits(0.25f, 10.0f);

        Input_ShowLabel.Name = "Show Status Label";
        Input_ShowLabel.SetYesNo(1);

        Input_LabelHorizPos.Name = "Label Horizontal Position (1-150)";
        Input_LabelHorizPos.SetInt(5);
        Input_LabelHorizPos.SetIntLimits(1, 150);

        Input_LabelVertPos.Name = "Label Vertical Position (1-100)";
        Input_LabelVertPos.SetInt(92);
        Input_LabelVertPos.SetIntLimits(1, 100);

        return;
    }

    int& r_LabelLineNumber = sc.GetPersistentInt(1);

    if (sc.LastCallToFunction)
    {
        if (r_LabelLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_LabelLineNumber);
            r_LabelLineNumber = 0;
        }
        return;
    }

    if (sc.ArraySize <= 0)
        return;

    if (sc.IsFullRecalculation)
    {
        r_LabelLineNumber = 0;
    }

    const int ibStartSeconds = Input_IBStartTime.GetTime();
    const int ibEndSeconds = Input_IBEndTime.GetTime();
    const int rthEndSeconds = Input_RTHEndTime.GetTime();
    const double extMult = static_cast<double>(Input_ExtMultiplier.GetFloat());

    // Start from the beginning of the trading day containing UpdateStartIndex
    // so live bar updates remain exact and replay-safe without persistent drift.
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
    bool hasIB = false;
    bool ibComplete = false;
    double ibHigh = -DBL_MAX;
    double ibLow = DBL_MAX;

    for (int i = startIndex; i < sc.ArraySize; ++i)
    {
        const SCDateTime barDateTime = sc.BaseDateTimeIn[i];
        const int tradingDay = sc.GetTradingDayDate(barDateTime);

        if (tradingDay != currentTradingDay)
        {
            currentTradingDay = tradingDay;
            hasIB = false;
            ibComplete = false;
            ibHigh = -DBL_MAX;
            ibLow = DBL_MAX;
        }

        const SCDateTime ibStartDT(tradingDay, ibStartSeconds);
        const SCDateTime ibEndDT(tradingDay, ibEndSeconds);
        const SCDateTime rthEndDT(tradingDay, rthEndSeconds);

        const double barHigh = static_cast<double>(sc.High[i]);
        const double barLow = static_cast<double>(sc.Low[i]);

        if (barDateTime >= ibStartDT && barDateTime < ibEndDT)
        {
            if (!hasIB)
            {
                ibHigh = barHigh;
                ibLow = barLow;
                hasIB = true;
            }
            else
            {
                if (barHigh > ibHigh)
                    ibHigh = barHigh;
                if (barLow < ibLow)
                    ibLow = barLow;
            }

            Subgraph_IBHigh[i]  = 0.0f;
            Subgraph_IBLow[i]   = 0.0f;
            Subgraph_IBMid[i]   = 0.0f;
            Subgraph_IBExtUp[i] = 0.0f;
            Subgraph_IBExtDn[i] = 0.0f;
        }
        else if (hasIB && barDateTime >= ibEndDT && barDateTime <= rthEndDT)
        {
            ibComplete = true;
            const double ibRange = ibHigh - ibLow;
            const double ibMid = 0.5 * (ibHigh + ibLow);
            const double extUp = ibHigh + extMult * ibRange;
            const double extDn = ibLow - extMult * ibRange;

            Subgraph_IBHigh[i]  = static_cast<float>(ibHigh);
            Subgraph_IBLow[i]   = static_cast<float>(ibLow);
            Subgraph_IBMid[i]   = static_cast<float>(ibMid);
            Subgraph_IBExtUp[i] = static_cast<float>(extUp);
            Subgraph_IBExtDn[i] = static_cast<float>(extDn);
        }
        else
        {
            Subgraph_IBHigh[i]  = 0.0f;
            Subgraph_IBLow[i]   = 0.0f;
            Subgraph_IBMid[i]   = 0.0f;
            Subgraph_IBExtUp[i] = 0.0f;
            Subgraph_IBExtDn[i] = 0.0f;
        }
    }

    // Manage pure-ASCII on-chart status label
    if (sc.HideStudy || !Input_ShowLabel.GetYesNo())
    {
        if (r_LabelLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_LabelLineNumber);
            r_LabelLineNumber = 0;
        }
        return;
    }

    if (r_LabelLineNumber != 0 && sc.ChartDrawingExists(sc.ChartNumber, r_LabelLineNumber) == 0)
    {
        r_LabelLineNumber = 0;
    }

    const double lastPrice = static_cast<double>(sc.Close[sc.ArraySize - 1]);
    SCString labelText;

    if (!hasIB)
    {
        labelText = "IB: WAITING FOR RTH OPEN";
    }
    else
    {
        const double ibWidth = ibHigh - ibLow;
        const char* posState = "INSIDE IB";
        if (lastPrice > ibHigh)
            posState = "ABOVE IB";
        else if (lastPrice < ibLow)
            posState = "BELOW IB";

        if (ibComplete)
        {
            labelText.Format("IB Width: %.2f pts | %s (H: %.2f L: %.2f)", ibWidth, posState, ibHigh, ibLow);
        }
        else
        {
            labelText.Format("IB Forming: %.2f pts | %s (H: %.2f L: %.2f)", ibWidth, posState, ibHigh, ibLow);
        }
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.Region = sc.GraphRegion;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginDateTime = SCDateTime(Input_LabelHorizPos.GetInt(), 0);
    Tool.BeginValue = static_cast<float>(Input_LabelVertPos.GetInt());
    Tool.Color = RGB(235, 235, 235);
    Tool.FontBackColor = RGB(25, 28, 34);
    Tool.TransparentLabelBackground = 0;
    Tool.FontFace = "Consolas";
    Tool.FontSize = 10;
    Tool.FontBold = 1;
    Tool.Text = labelText;

    if (r_LabelLineNumber != 0)
        Tool.LineNumber = r_LabelLineNumber;

    if (sc.UseTool(Tool) > 0)
        r_LabelLineNumber = Tool.LineNumber;
}
