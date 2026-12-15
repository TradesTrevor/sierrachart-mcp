#include "sierrachart.h"

#include <algorithm>

SCDLLName("Bench_GdiHud")

struct GdiHudState
{
    double SessionHigh = 0.0;
    double SessionLow = 0.0;
    double LastPrice = 0.0;
    bool HasData = false;
    SCString RowSymbol;
    SCString RowRange;
    SCString RowLast;
};

static void DrawGdiHud(HWND WindowHandle, HDC DeviceContext, SCStudyInterfaceRef sc)
{
    (void)WindowHandle;

    auto* State = static_cast<GdiHudState*>(sc.GetPersistentPointer(1));
    if (State == nullptr || !State->HasData)
        return;

    const int Left = 16;
    const int Top = 32;
    const int Width = 290;
    const int RowHeight = 20;
    const int PaddingY = 10;
    const int Height = PaddingY * 2 + RowHeight * 3;

    n_ACSIL::s_GraphicsColor BgColor;
    BgColor.SetRGB(18, 22, 28);

    n_ACSIL::s_GraphicsColor BorderColor;
    BorderColor.SetRGB(80, 96, 118);

    n_ACSIL::s_GraphicsColor TextColor;
    TextColor.SetRGB(230, 236, 245);

    n_ACSIL::s_GraphicsBrush FillBrush;
    FillBrush.m_BrushType = n_ACSIL::s_GraphicsBrush::BRUSH_TYPE_SOLID;
    FillBrush.m_BrushColor = BgColor;

    n_ACSIL::s_GraphicsPen BorderPen;
    BorderPen.m_PenColor = BorderColor;
    BorderPen.m_PenStyle = n_ACSIL::s_GraphicsPen::e_PenStyle::PEN_STYLE_SOLID;
    BorderPen.m_Width = 1;

    n_ACSIL::s_GraphicsFont HudFont;
    HudFont.m_FaceName = "Consolas";
    HudFont.m_Height = 14;
    HudFont.m_Weight = FW_NORMAL;

    sc.Graphics.SetTextFont(HudFont);
    sc.Graphics.SetBrush(FillBrush);
    sc.Graphics.SetPen(BorderPen);

    n_ACSIL::s_GraphicsRectangle PanelRect;
    PanelRect.Left = Left;
    PanelRect.Top = Top;
    PanelRect.Right = Left + Width;
    PanelRect.Bottom = Top + Height;
    sc.Graphics.DrawRectangle(PanelRect);

    n_ACSIL::s_GraphicsPen TextPen;
    TextPen.m_PenColor = TextColor;
    TextPen.m_PenStyle = n_ACSIL::s_GraphicsPen::e_PenStyle::PEN_STYLE_SOLID;
    TextPen.m_Width = 1;
    sc.Graphics.SetPen(TextPen);

    ::SetBkMode(DeviceContext, TRANSPARENT);
    ::SetTextColor(DeviceContext, RGB(230, 236, 245));

    const int TextX = Left + 12;
    sc.Graphics.DrawTextAt(State->RowSymbol, TextX, Top + PaddingY);
    sc.Graphics.DrawTextAt(State->RowRange, TextX, Top + PaddingY + RowHeight);
    sc.Graphics.DrawTextAt(State->RowLast, TextX, Top + PaddingY + RowHeight * 2);

    sc.Graphics.ResetTextFont();
    sc.Graphics.ResetPen();
    sc.Graphics.ResetBrush();
}

SCSFExport scsf_BenchGdiHud(SCStudyInterfaceRef sc)
{
    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench GDI Session Box HUD";
        sc.AutoLoop = 0;
        sc.GraphRegion = 0;
        sc.UpdateAlways = 1;
        return;
    }

    auto* State = static_cast<GdiHudState*>(sc.GetPersistentPointer(1));

    if (sc.LastCallToFunction)
    {
        sc.p_GDIFunction = nullptr;
        if (State != nullptr)
        {
            delete State;
            sc.SetPersistentPointer(1, nullptr);
        }
        return;
    }

    if (sc.HideStudy)
    {
        sc.p_GDIFunction = nullptr;
        return;
    }

    if (State == nullptr)
    {
        State = new GdiHudState();
        sc.SetPersistentPointer(1, State);
    }

    if (sc.ArraySize <= 0)
    {
        State->HasData = false;
        sc.p_GDIFunction = DrawGdiHud;
        return;
    }

    const int LastIdx = sc.ArraySize - 1;
    const int CurrentDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[LastIdx]);

    double SessionHigh = static_cast<double>(sc.High[LastIdx]);
    double SessionLow = static_cast<double>(sc.Low[LastIdx]);
    const double LastPrice = static_cast<double>(sc.Close[LastIdx]);

    for (int i = LastIdx - 1; i >= 0; --i)
    {
        if (sc.GetTradingDayDate(sc.BaseDateTimeIn[i]) != CurrentDay)
            break;
        SessionHigh = (std::max)(SessionHigh, static_cast<double>(sc.High[i]));
        SessionLow = (std::min)(SessionLow, static_cast<double>(sc.Low[i]));
    }

    const double SessionRange = SessionHigh - SessionLow;

    State->SessionHigh = SessionHigh;
    State->SessionLow = SessionLow;
    State->LastPrice = LastPrice;
    State->HasData = true;

    State->RowSymbol.Format("SYMBOL : %s", sc.Symbol.GetChars());
    State->RowRange.Format("RANGE  : %.2f (%.2f - %.2f)", SessionRange, SessionLow, SessionHigh);
    State->RowLast.Format("LAST   : %.2f", LastPrice);

    sc.p_GDIFunction = DrawGdiHud;
}
