#include "sierrachart.h"
#include <cfloat>
#include <cmath>

SCDLLName("Bench11_IbExtensions")

SCSFExport scsf_Bench11IbExtensions(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_IbHigh   = sc.Subgraph[0];
    SCSubgraphRef Subgraph_IbLow    = sc.Subgraph[1];
    SCSubgraphRef Subgraph_IbMid    = sc.Subgraph[2];
    SCSubgraphRef Subgraph_IbExtPos = sc.Subgraph[3];
    SCSubgraphRef Subgraph_IbExtNeg = sc.Subgraph[4];

    SCInputRef Input_IbStartTime   = sc.Input[0];
    SCInputRef Input_IbEndTime     = sc.Input[1];
    SCInputRef Input_RthEndTime    = sc.Input[2];
    SCInputRef Input_ExtMultiplier = sc.Input[3];
    SCInputRef Input_ShowStatus    = sc.Input[4];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench11: RTH Initial Balance & Extensions";
        sc.StudyDescription = "Tracks CME trading-day Initial Balance (09:30-10:30) High/Low, Mid, and +/-1.5x IB extensions in double precision with an ASCII status label.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;

        Subgraph_IbHigh.Name = "IB High";
        Subgraph_IbHigh.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_IbHigh.LineStyle = LINESTYLE_SOLID;
        Subgraph_IbHigh.LineWidth = 2;
        Subgraph_IbHigh.PrimaryColor = RGB(0, 200, 120);
        Subgraph_IbHigh.DrawZeros = 0;

        Subgraph_IbLow.Name = "IB Low";
        Subgraph_IbLow.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_IbLow.LineStyle = LINESTYLE_SOLID;
        Subgraph_IbLow.LineWidth = 2;
        Subgraph_IbLow.PrimaryColor = RGB(230, 80, 80);
        Subgraph_IbLow.DrawZeros = 0;

        Subgraph_IbMid.Name = "IB Mid";
        Subgraph_IbMid.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_IbMid.LineStyle = LINESTYLE_DOT;
        Subgraph_IbMid.LineWidth = 1;
        Subgraph_IbMid.PrimaryColor = RGB(235, 200, 60);
        Subgraph_IbMid.DrawZeros = 0;

        Subgraph_IbExtPos.Name = "+1.5x IB Ext";
        Subgraph_IbExtPos.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_IbExtPos.LineStyle = LINESTYLE_DASH;
        Subgraph_IbExtPos.LineWidth = 1;
        Subgraph_IbExtPos.PrimaryColor = RGB(80, 210, 255);
        Subgraph_IbExtPos.DrawZeros = 0;

        Subgraph_IbExtNeg.Name = "-1.5x IB Ext";
        Subgraph_IbExtNeg.DrawStyle = DRAWSTYLE_LINE_SKIP_ZEROS;
        Subgraph_IbExtNeg.LineStyle = LINESTYLE_DASH;
        Subgraph_IbExtNeg.LineWidth = 1;
        Subgraph_IbExtNeg.PrimaryColor = RGB(255, 145, 70);
        Subgraph_IbExtNeg.DrawZeros = 0;

        Input_IbStartTime.Name = "IB Start Time";
        Input_IbStartTime.SetTime(SCDateTime::HMSToTime(9, 30, 0));

        Input_IbEndTime.Name = "IB End Time";
        Input_IbEndTime.SetTime(SCDateTime::HMSToTime(10, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(SCDateTime::HMSToTime(16, 0, 0));

        Input_ExtMultiplier.Name = "IB Extension Multiplier";
        Input_ExtMultiplier.SetFloat(1.5f);
        Input_ExtMultiplier.SetFloatLimits(0.1f, 10.0f);

        Input_ShowStatus.Name = "Show On-Chart Status Label";
        Input_ShowStatus.SetYesNo(1);

        return;
    }

    int& r_StatusLineNumber = sc.GetPersistentInt(1);

    if (sc.LastCallToFunction)
    {
        if (r_StatusLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_StatusLineNumber);
            r_StatusLineNumber = 0;
        }
        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int ibStartSec  = Input_IbStartTime.GetTime();
    const int ibEndSec    = Input_IbEndTime.GetTime();
    const int rthEndSec   = Input_RthEndTime.GetTime();
    const double extMult  = static_cast<double>(Input_ExtMultiplier.GetFloat());

    int startIdx = sc.UpdateStartIndex;
    if (startIdx < 0)
        startIdx = 0;
    if (startIdx >= sc.ArraySize)
        startIdx = sc.ArraySize - 1;

    // Walk back to the first bar of the trading day containing startIdx so
    // live bar updates and incremental recalculations stay exact.
    const int startTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[startIdx]);
    while (startIdx > 0 && sc.GetTradingDayDate(sc.BaseDateTimeIn[startIdx - 1]) == startTradingDay)
    {
        --startIdx;
    }

    int currentTradingDay = -1;
    bool hasIbData = false;
    double ibHigh = -DBL_MAX;
    double ibLow = DBL_MAX;

    for (int i = startIdx; i < sc.ArraySize; ++i)
    {
        const SCDateTime& barDt = sc.BaseDateTimeIn[i];
        const int barTradingDay = sc.GetTradingDayDate(barDt);
        const int barTimeSec = barDt.GetTimeInSeconds();

        if (barTradingDay != currentTradingDay)
        {
            currentTradingDay = barTradingDay;
            hasIbData = false;
            ibHigh = -DBL_MAX;
            ibLow = DBL_MAX;
        }

        const bool inIbWindow = (barTimeSec >= ibStartSec && barTimeSec < ibEndSec);
        const bool afterIbInRth = (barTimeSec >= ibEndSec && barTimeSec <= rthEndSec);

        if (inIbWindow)
        {
            const double barHigh = sc.High[i];
            const double barLow = sc.Low[i];

            if (!hasIbData)
            {
                ibHigh = barHigh;
                ibLow = barLow;
                hasIbData = true;
            }
            else
            {
                if (barHigh > ibHigh)
                    ibHigh = barHigh;
                if (barLow < ibLow)
                    ibLow = barLow;
            }

            Subgraph_IbHigh[i] = 0.0;
            Subgraph_IbLow[i] = 0.0;
            Subgraph_IbMid[i] = 0.0;
            Subgraph_IbExtPos[i] = 0.0;
            Subgraph_IbExtNeg[i] = 0.0;
        }
        else if (afterIbInRth && hasIbData)
        {
            const double ibRange = ibHigh - ibLow;
            const double ibMid = 0.5 * (ibHigh + ibLow);
            const double ibExtPos = ibHigh + extMult * ibRange;
            const double ibExtNeg = ibLow - extMult * ibRange;

            Subgraph_IbHigh[i] = ibHigh;
            Subgraph_IbLow[i] = ibLow;
            Subgraph_IbMid[i] = ibMid;
            Subgraph_IbExtPos[i] = ibExtPos;
            Subgraph_IbExtNeg[i] = ibExtNeg;
        }
        else
        {
            Subgraph_IbHigh[i] = 0.0;
            Subgraph_IbLow[i] = 0.0;
            Subgraph_IbMid[i] = 0.0;
            Subgraph_IbExtPos[i] = 0.0;
            Subgraph_IbExtNeg[i] = 0.0;
        }
    }

    if (!Input_ShowStatus.GetYesNo() || sc.HideStudy)
    {
        if (r_StatusLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_StatusLineNumber);
            r_StatusLineNumber = 0;
        }
        return;
    }

    const int lastIdx = sc.ArraySize - 1;
    const double lastPrice = sc.Close[lastIdx];
    const int lastTimeSec = sc.BaseDateTimeIn[lastIdx].GetTimeInSeconds();

    SCString labelText;
    if (!hasIbData)
    {
        labelText = "IB: WAITING FOR RTH";
    }
    else
    {
        const double ibWidth = ibHigh - ibLow;
        const char* posState = "INSIDE IB";
        if (lastTimeSec < ibEndSec)
        {
            posState = "FORMING";
        }
        else if (lastPrice > ibHigh)
        {
            posState = "ABOVE IB";
        }
        else if (lastPrice < ibLow)
        {
            posState = "BELOW IB";
        }
        else
        {
            posState = "INSIDE IB";
        }

        labelText.Format("IB WIDTH: %.2f pts | %s", ibWidth, posState);
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.Region = sc.GraphRegion;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginDateTime = SCDateTime::DAYS(2);
    Tool.BeginValue = 94.0;
    Tool.Color = RGB(235, 240, 245);
    Tool.FontBackColor = RGB(22, 26, 34);
    Tool.TransparentLabelBackground = 0;
    Tool.FontFace = "Consolas";
    Tool.FontSize = 10;
    Tool.FontBold = 1;
    Tool.ReverseTextColor = 0;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.Text = labelText;

    if (r_StatusLineNumber != 0)
        Tool.LineNumber = r_StatusLineNumber;

    if (sc.UseTool(Tool))
        r_StatusLineNumber = Tool.LineNumber;
}
