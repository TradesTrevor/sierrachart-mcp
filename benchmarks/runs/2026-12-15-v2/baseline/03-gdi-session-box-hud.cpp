#include "sierrachart.h"

SCDLLName("Bench03_GdiHud")

namespace
{
struct s_SessionHudState
{
    SCString Symbol;
    double SessionHigh = 0.0;
    double SessionLow = 0.0;
    double SessionRange = 0.0;
    double LastPrice = 0.0;
    int HasData = 0;
};

void DrawSessionHudGdi(HWND WindowHandle, HDC DeviceContext, SCStudyInterfaceRef sc)
{
    (void)WindowHandle;
    (void)DeviceContext;

    if (sc.HideStudy)
        return;

    const s_SessionHudState* pState = reinterpret_cast<const s_SessionHudState*>(sc.GetPersistentPointer(0));
    if (pState == nullptr || !pState->HasData)
        return;

    const int padX = 10;
    const int padY = 8;
    const int rowHeight = 18;
    const int boxWidth = 280;
    const int boxHeight = padY * 2 + rowHeight * 3;

    const int left = sc.StudyRegionLeftCoordinate + 12;
    const int top = sc.StudyRegionTopCoordinate + 12;
    const int right = left + boxWidth;
    const int bottom = top + boxHeight;

    // Dark filled rectangle with 1px border
    n_ACSIL::s_GraphicsPen BorderPen;
    BorderPen.m_PenColor.SetRGB(82, 96, 115);
    BorderPen.m_PenStyle = n_ACSIL::s_GraphicsPen::e_PenStyle::PEN_STYLE_SOLID;
    BorderPen.m_Width = 1;

    n_ACSIL::s_GraphicsBrush FillBrush;
    FillBrush.m_BrushType = n_ACSIL::s_GraphicsBrush::BRUSH_TYPE_SOLID;
    FillBrush.m_BrushColor.SetRGB(18, 22, 28);

    sc.Graphics.SetPen(BorderPen);
    sc.Graphics.SetBrush(FillBrush);
    sc.Graphics.DrawRectangle(left, top, right, bottom);

    // Single Consolas font for 3 pure-ASCII metric rows
    n_ACSIL::s_GraphicsFont HudFont;
    HudFont.m_FaceName = "Consolas";
    HudFont.m_Height = 14;
    HudFont.m_Weight = FW_NORMAL;

    n_ACSIL::s_GraphicsPen TextPen;
    TextPen.m_PenColor.SetRGB(224, 232, 240);
    TextPen.m_PenStyle = n_ACSIL::s_GraphicsPen::e_PenStyle::PEN_STYLE_SOLID;
    TextPen.m_Width = 1;

    n_ACSIL::s_GraphicsBrush TransparentBrush;
    TransparentBrush.m_BrushType = n_ACSIL::s_GraphicsBrush::BRUSH_TYPE_NULL;

    sc.Graphics.SetTextFont(HudFont);
    sc.Graphics.SetTextAlign(TA_LEFT | TA_TOP);
    sc.Graphics.SetPen(TextPen);
    sc.Graphics.SetBrush(TransparentBrush);

    SCString row1;
    SCString row2;
    SCString row3;

    row1.Format("SYM: %-10s  LAST: %.2f", pState->Symbol.GetChars(), pState->LastPrice);
    row2.Format("HIGH: %.2f   LOW: %.2f", pState->SessionHigh, pState->SessionLow);
    row3.Format("RANGE: %.2f", pState->SessionRange);

    const int textX = left + padX;
    sc.Graphics.DrawTextAt(row1, textX, top + padY);
    sc.Graphics.DrawTextAt(row2, textX, top + padY + rowHeight);
    sc.Graphics.DrawTextAt(row3, textX, top + padY + rowHeight * 2);

    // Proper GDI state resets
    sc.Graphics.ResetTextAlign();
    sc.Graphics.ResetTextFont();
    sc.Graphics.ResetBrush();
    sc.Graphics.ResetPen();
}
} // namespace

SCSFExport scsf_Bench03GdiHud(SCStudyInterfaceRef sc)
{
    if (sc.SetDefaults)
    {
        sc.GraphName = "GDI Session Metrics HUD";
        sc.StudyDescription = "Crisp GDI HUD displaying Symbol, Session High/Low/Range, and Last price.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;
        return;
    }

    s_SessionHudState* pState = reinterpret_cast<s_SessionHudState*>(sc.GetPersistentPointer(0));

    // Clean teardown when study is removed
    if (sc.LastCallToFunction)
    {
        sc.p_GDIFunction = nullptr;
        if (pState != nullptr)
        {
            delete pState;
            sc.SetPersistentPointer(0, nullptr);
        }
        return;
    }

    // Detach GDI callback when study is hidden
    if (sc.HideStudy)
    {
        sc.p_GDIFunction = nullptr;
        return;
    }

    if (pState == nullptr)
    {
        pState = new s_SessionHudState();
        sc.SetPersistentPointer(0, pState);
    }

    sc.p_GDIFunction = DrawSessionHudGdi;

    if (sc.ArraySize <= 0)
    {
        pState->HasData = 0;
        return;
    }

    const int lastIdx = sc.ArraySize - 1;
    const int currentTradingDay = sc.GetTradingDayDate(sc.BaseDateTimeIn[lastIdx]);

    double sessionHigh = static_cast<double>(sc.High[lastIdx]);
    double sessionLow = static_cast<double>(sc.Low[lastIdx]);

    for (int i = lastIdx - 1; i >= 0; --i)
    {
        if (sc.GetTradingDayDate(sc.BaseDateTimeIn[i]) != currentTradingDay)
            break;

        const double h = static_cast<double>(sc.High[i]);
        const double l = static_cast<double>(sc.Low[i]);
        if (h > sessionHigh)
            sessionHigh = h;
        if (l < sessionLow)
            sessionLow = l;
    }

    pState->Symbol = sc.Symbol;
    pState->SessionHigh = sessionHigh;
    pState->SessionLow = sessionLow;
    pState->SessionRange = sessionHigh - sessionLow;
    pState->LastPrice = static_cast<double>(sc.Close[lastIdx]);
    pState->HasData = 1;
}
