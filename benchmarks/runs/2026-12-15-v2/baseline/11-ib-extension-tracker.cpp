#include "sierrachart.h"
#include <cmath>

SCDLLName("Bench11_IbExtensions")

SCSFExport scsf_Bench11IbExtensions(SCStudyInterfaceRef sc)
{
    SCSubgraphRef Subgraph_IbHigh   = sc.Subgraph[0];
    SCSubgraphRef Subgraph_IbLow    = sc.Subgraph[1];
    SCSubgraphRef Subgraph_IbMid    = sc.Subgraph[2];
    SCSubgraphRef Subgraph_ExtUpper = sc.Subgraph[3];
    SCSubgraphRef Subgraph_ExtLower = sc.Subgraph[4];

    SCInputRef Input_IbStartTime = sc.Input[0];
    SCInputRef Input_IbEndTime   = sc.Input[1];
    SCInputRef Input_RthEndTime  = sc.Input[2];
    SCInputRef Input_ExtMult     = sc.Input[3];
    SCInputRef Input_ShowLabel   = sc.Input[4];

    if (sc.SetDefaults)
    {
        sc.GraphName = "RTH Initial Balance & Extension Lines";
        sc.StudyDescription = "Tracks RTH Initial Balance (IB) High/Low/Mid and +/-1.5x IB extensions using CME trading-day dates with an on-chart ASCII status label.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.DrawZeros = 0;

        Subgraph_IbHigh.Name = "IB High";
        Subgraph_IbHigh.DrawStyle = DRAWSTYLE_HORIZONTAL_LINE;
        Subgraph_IbHigh.PrimaryColor = RGB(0, 190, 255);
        Subgraph_IbHigh.LineWidth = 2;
        Subgraph_IbHigh.DrawZeros = 0;

        Subgraph_IbLow.Name = "IB Low";
        Subgraph_IbLow.DrawStyle = DRAWSTYLE_HORIZONTAL_LINE;
        Subgraph_IbLow.PrimaryColor = RGB(255, 140, 0);
        Subgraph_IbLow.LineWidth = 2;
        Subgraph_IbLow.DrawZeros = 0;

        Subgraph_IbMid.Name = "IB Mid";
        Subgraph_IbMid.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_IbMid.PrimaryColor = RGB(180, 180, 180);
        Subgraph_IbMid.LineWidth = 1;
        Subgraph_IbMid.DrawZeros = 0;

        Subgraph_ExtUpper.Name = "+1.5x IB Extension";
        Subgraph_ExtUpper.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_ExtUpper.PrimaryColor = RGB(80, 220, 120);
        Subgraph_ExtUpper.LineWidth = 1;
        Subgraph_ExtUpper.DrawZeros = 0;

        Subgraph_ExtLower.Name = "-1.5x IB Extension";
        Subgraph_ExtLower.DrawStyle = DRAWSTYLE_DASH;
        Subgraph_ExtLower.PrimaryColor = RGB(235, 90, 90);
        Subgraph_ExtLower.LineWidth = 1;
        Subgraph_ExtLower.DrawZeros = 0;

        Input_IbStartTime.Name = "IB Start Time";
        Input_IbStartTime.SetTime(HMSToTime(9, 30, 0));

        Input_IbEndTime.Name = "IB End Time";
        Input_IbEndTime.SetTime(HMSToTime(10, 30, 0));

        Input_RthEndTime.Name = "RTH End Time";
        Input_RthEndTime.SetTime(HMSToTime(16, 0, 0));

        Input_ExtMult.Name = "IB Extension Multiplier";
        Input_ExtMult.SetFloat(1.5f);
        Input_ExtMult.SetFloatLimits(0.1f, 10.0f);

        Input_ShowLabel.Name = "Show On-Chart Status Label";
        Input_ShowLabel.SetYesNo(1);

        return;
    }

    if (sc.ArraySize <= 0)
        return;

    const int ibStartSec = Input_IbStartTime.GetTime();
    const int ibEndSec   = Input_IbEndTime.GetTime();
    const int rthEndSec  = Input_RthEndTime.GetTime();
    const double extMult = static_cast<double>(Input_ExtMult.GetFloat());

    // Back up to the beginning of the trading day containing UpdateStartIndex
    // so IB High/Low are always reconstructed accurately on partial/live updates.
    int startIndex = sc.UpdateStartIndex;
    if (startIndex < 0)
        startIndex = 0;

    if (startIndex > 0)
    {
        const int startTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[startIndex]);
        while (startIndex > 0 && sc.GetTradingDayDate(sc.BaseDateTimeIn[startIndex - 1]) == startTradingDay)
        {
            --startIndex;
        }
    }

    int currentTradingDay = -1;
    bool hasIb = false;
    bool ibComplete = false;
    double ibHigh = 0.0;
    double ibLow = 0.0;

    for (int i = startIndex; i < sc.ArraySize; ++i)
    {
        const SCDateTime& barDT = sc.BaseDateTimeIn[i];
        const int barTradingDay = sc.GetTradingDayDate(barDT);
        const int barTimeSec = barDT.GetTime();

        if (barTradingDay != currentTradingDay)
        {
            currentTradingDay = barTradingDay;
            hasIb = false;
            ibComplete = false;
            ibHigh = 0.0;
            ibLow = 0.0;
        }

        const bool inIbWindow = (barTimeSec >= ibStartSec && barTimeSec < ibEndSec);
        const bool inPostIbRth = (barTimeSec >= ibEndSec && barTimeSec <= rthEndSec);

        if (inIbWindow)
        {
            const double barHigh = static_cast<double>(sc.High[i]);
            const double barLow  = static_cast<double>(sc.Low[i]);

            if (!hasIb)
            {
                ibHigh = barHigh;
                ibLow = barLow;
                hasIb = true;
            }
            else
            {
                if (barHigh > ibHigh)
                    ibHigh = barHigh;
                if (barLow < ibLow)
                    ibLow = barLow;
            }
        }
        else if (inPostIbRth && hasIb)
        {
            ibComplete = true;
        }

        if (inPostIbRth && hasIb)
        {
            const double ibRange  = ibHigh - ibLow;
            const double ibMid    = 0.5 * (ibHigh + ibLow);
            const double extUpper = ibHigh + extMult * ibRange;
            const double extLower = ibLow - extMult * ibRange;

            Subgraph_IbHigh[i]   = static_cast<float>(ibHigh);
            Subgraph_IbLow[i]    = static_cast<float>(ibLow);
            Subgraph_IbMid[i]    = static_cast<float>(ibMid);
            Subgraph_ExtUpper[i] = static_cast<float>(extUpper);
            Subgraph_ExtLower[i] = static_cast<float>(extLower);
        }
        else
        {
            Subgraph_IbHigh[i]   = 0.0f;
            Subgraph_IbLow[i]    = 0.0f;
            Subgraph_IbMid[i]    = 0.0f;
            Subgraph_ExtUpper[i] = 0.0f;
            Subgraph_ExtLower[i] = 0.0f;
        }
    }

    const int kStatusLineNumber = 110001;

    if (!Input_ShowLabel.GetYesNo())
    {
        sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, kStatusLineNumber);
        return;
    }

    const int lastIndex = sc.ArraySize - 1;
    const double lastPrice = static_cast<double>(sc.Close[lastIndex]);
    SCString statusText;

    if (!hasIb)
    {
        statusText = "IB: WAITING FOR RTH OPEN";
    }
    else
    {
        const double ibWidth = ibHigh - ibLow;
        const char* positionStr = "INSIDE IB";
        if (lastPrice > ibHigh)
            positionStr = "ABOVE IB";
        else if (lastPrice < ibLow)
            positionStr = "BELOW IB";

        if (ibComplete)
        {
            statusText.Format(
                "IB Width: %.2f pts | Price: %s | IBH: %.2f IBL: %.2f",
                ibWidth,
                positionStr,
                ibHigh,
                ibLow
            );
        }
        else
        {
            statusText.Format(
                "IB FORMING | Width: %.2f pts | Price: %s | IBH: %.2f IBL: %.2f",
                ibWidth,
                positionStr,
                ibHigh,
                ibLow
            );
        }
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.LineNumber = kStatusLineNumber;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.Region = sc.GraphRegion;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginIndex = lastIndex;
    Tool.BeginValue = 95.0f;
    Tool.Color = RGB(235, 240, 245);
    Tool.FontBackColor = RGB(20, 24, 32);
    Tool.TransparentLabelBackground = 0;
    Tool.FontSize = 10;
    Tool.FontBold = 1;
    Tool.TextAlignment = DT_RIGHT | DT_TOP;
    Tool.Text = statusText;
    sc.UseTool(Tool);
}
