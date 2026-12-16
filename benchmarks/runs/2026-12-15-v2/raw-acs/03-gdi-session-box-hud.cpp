#include "sierrachart.h"
#include <algorithm>

SCDLLName("Bench03_GdiHud")

namespace
{
    constexpr int kHudStatePointerKey = 1;

    struct SessionHudState
    {
        SCString Symbol;
        double SessionHigh = 0.0;
        double SessionLow = 0.0;
        double SessionRange = 0.0;
        double LastPrice = 0.0;
        int OffsetX = 12;
        int OffsetY = 12;
        int FontPointSize = 10;
        bool HasData = false;
    };

    void SCDLLCALL DrawSessionBoxHudGdi(HWND WindowHandle, HDC DeviceContext, SCStudyInterfaceRef sc)
    {
        (void)WindowHandle;
        (void)DeviceContext;

        if (sc.HideStudy)
            return;

        const SessionHudState* p_State =
            static_cast<const SessionHudState*>(sc.GetPersistentPointer(kHudStatePointerKey));
        if (p_State == nullptr || !p_State->HasData)
            return;

        n_ACSIL::s_GraphicsFont font;
        font.m_FaceName = "Consolas";
        font.m_Height = p_State->FontPointSize;
        font.m_Weight = FW_NORMAL;

        n_ACSIL::s_GraphicsBrush backgroundBrush;
        backgroundBrush.m_BrushType = n_ACSIL::s_GraphicsBrush::BRUSH_TYPE_SOLID;
        backgroundBrush.m_BrushColor.SetRGB(18, 22, 28);

        n_ACSIL::s_GraphicsPen borderPen;
        borderPen.m_PenStyle = n_ACSIL::s_GraphicsPen::e_PenStyle::PEN_STYLE_SOLID;
        borderPen.m_PenColor.SetRGB(86, 98, 114);
        borderPen.m_Width = 1;

        n_ACSIL::s_GraphicsColor textColor;
        textColor.SetRGB(232, 238, 246);

        SCString row1;
        SCString row2;
        SCString row3;
        row1.Format("SYM: %-10s  LAST: %.2f", p_State->Symbol.GetChars(), p_State->LastPrice);
        row2.Format("HI:  %.2f   LO: %.2f", p_State->SessionHigh, p_State->SessionLow);
        row3.Format("RNG: %.2f", p_State->SessionRange);

        sc.Graphics.SetTextFont(font);
        sc.Graphics.SetBackgroundMode(TRANSPARENT);
        sc.Graphics.SetTextAlign(TA_LEFT | TA_TOP);
        sc.Graphics.SetTextColor(textColor);

        n_ACSIL::s_GraphicsSize sz1;
        n_ACSIL::s_GraphicsSize sz2;
        n_ACSIL::s_GraphicsSize sz3;
        sc.Graphics.GetTextSize(row1, sz1);
        sc.Graphics.GetTextSize(row2, sz2);
        sc.Graphics.GetTextSize(row3, sz3);

        const int maxTextWidth = (std::max)(sz1.Width, (std::max)(sz2.Width, sz3.Width));
        const int lineHeight = (std::max)(14, (std::max)(sz1.Height, (std::max)(sz2.Height, sz3.Height)));
        const int padX = 10;
        const int padY = 8;
        const int rowGap = 4;

        const int boxLeft = sc.StudyRegionLeftCoordinate + p_State->OffsetX;
        const int boxTop = sc.StudyRegionTopCoordinate + p_State->OffsetY;
        const int boxRight = boxLeft + maxTextWidth + (padX * 2);
        const int boxBottom = boxTop + (padY * 2) + (lineHeight * 3) + (rowGap * 2);

        sc.Graphics.SetBrush(backgroundBrush);
        sc.Graphics.SetPen(borderPen);
        sc.Graphics.DrawRectangle(boxLeft, boxTop, boxRight, boxBottom);

        const int textX = boxLeft + padX;
        const int row1Y = boxTop + padY;
        const int row2Y = row1Y + lineHeight + rowGap;
        const int row3Y = row2Y + lineHeight + rowGap;

        sc.Graphics.DrawTextAt(row1, textX, row1Y);
        sc.Graphics.DrawTextAt(row2, textX, row2Y);
        sc.Graphics.DrawTextAt(row3, textX, row3Y);

        sc.Graphics.ResetPen();
        sc.Graphics.ResetBrush();
        sc.Graphics.ResetTextColor();
        sc.Graphics.ResetTextAlign();
        sc.Graphics.ResetBackgroundMode();
        sc.Graphics.ResetTextFont();
    }
}

SCSFExport scsf_Bench03GdiHud(SCStudyInterfaceRef sc)
{
    SCInputRef Input_OffsetX = sc.Input[0];
    SCInputRef Input_OffsetY = sc.Input[1];
    SCInputRef Input_FontSize = sc.Input[2];

    if (sc.SetDefaults)
    {
        sc.GraphName = "GDI Session Box HUD";
        sc.StudyDescription = "Crisp GDI HUD panel showing symbol, session high/low/range, and last price.";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.UpdateAlways = 1;

        Input_OffsetX.Name = "Panel X Offset (Pixels)";
        Input_OffsetX.SetInt(12);
        Input_OffsetX.SetIntLimits(0, 2000);

        Input_OffsetY.Name = "Panel Y Offset (Pixels)";
        Input_OffsetY.SetInt(12);
        Input_OffsetY.SetIntLimits(0, 2000);

        Input_FontSize.Name = "Font Size (Points)";
        Input_FontSize.SetInt(10);
        Input_FontSize.SetIntLimits(7, 24);

        return;
    }

    if (sc.LastCallToFunction)
    {
        sc.p_GDIFunction = nullptr;
        SessionHudState* p_State =
            static_cast<SessionHudState*>(sc.GetPersistentPointer(kHudStatePointerKey));
        if (p_State != nullptr)
        {
            delete p_State;
            sc.SetPersistentPointer(kHudStatePointerKey, nullptr);
        }
        return;
    }

    if (sc.HideStudy)
    {
        sc.p_GDIFunction = nullptr;
        return;
    }

    SessionHudState* p_State =
        static_cast<SessionHudState*>(sc.GetPersistentPointer(kHudStatePointerKey));
    if (p_State == nullptr)
    {
        p_State = new SessionHudState();
        sc.SetPersistentPointer(kHudStatePointerKey, p_State);
    }

    p_State->OffsetX = Input_OffsetX.GetInt();
    p_State->OffsetY = Input_OffsetY.GetInt();
    p_State->FontPointSize = Input_FontSize.GetInt();
    p_State->Symbol = sc.Symbol;

    if (sc.ArraySize <= 0)
    {
        p_State->HasData = false;
        sc.p_GDIFunction = DrawSessionBoxHudGdi;
        return;
    }

    const int lastIndex = sc.ArraySize - 1;
    const int currentTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[lastIndex]);

    double sessionHigh = static_cast<double>(sc.High[lastIndex]);
    double sessionLow = static_cast<double>(sc.Low[lastIndex]);

    for (int i = lastIndex - 1; i >= 0; --i)
    {
        if (sc.GetTradingDayDate(sc.BaseDateTimeIn[i]) != currentTradingDay)
            break;

        const double barHigh = static_cast<double>(sc.High[i]);
        const double barLow = static_cast<double>(sc.Low[i]);
        if (barHigh > sessionHigh)
            sessionHigh = barHigh;
        if (barLow < sessionLow)
            sessionLow = barLow;
    }

    p_State->SessionHigh = sessionHigh;
    p_State->SessionLow = sessionLow;
    p_State->SessionRange = sessionHigh - sessionLow;
    p_State->LastPrice = static_cast<double>(sc.Close[lastIndex]);
    p_State->HasData = true;

    sc.p_GDIFunction = DrawSessionBoxHudGdi;
}
