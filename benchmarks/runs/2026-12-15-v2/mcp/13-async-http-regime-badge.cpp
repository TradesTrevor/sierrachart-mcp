#include "sierrachart.h"
#include <cctype>
#include <cstring>

SCDLLName("Bench13_HttpBadge")

namespace
{
bool ExtractKeyValue(const SCString& response, const char* targetKey, SCString& outValue)
{
    outValue.Clear();
    if (response.IsEmpty() || targetKey == nullptr || targetKey[0] == '\0')
        return false;

    const char* text = response.GetChars();
    if (text == nullptr)
        return false;

    const size_t keyLen = std::strlen(targetKey);
    const char* p = text;

    while (*p != '\0')
    {
        // Locate current line boundaries.
        const char* lineStart = p;
        while (*p != '\0' && *p != '\n' && *p != '\r')
            ++p;
        const char* lineEnd = p;
        while (*p == '\n' || *p == '\r')
            ++p;

        // Trim leading whitespace on the line.
        while (lineStart < lineEnd && std::isspace(static_cast<unsigned char>(*lineStart)))
            ++lineStart;

        // Find '=' delimiter.
        const char* eq = lineStart;
        while (eq < lineEnd && *eq != '=')
            ++eq;

        if (eq == lineEnd)
            continue;

        // Trim trailing whitespace on key.
        const char* keyEnd = eq;
        while (keyEnd > lineStart && std::isspace(static_cast<unsigned char>(*(keyEnd - 1))))
            --keyEnd;

        const size_t foundKeyLen = static_cast<size_t>(keyEnd - lineStart);
        if (foundKeyLen != keyLen)
            continue;

        bool keyMatches = true;
        for (size_t k = 0; k < keyLen; ++k)
        {
            const int c1 = std::toupper(static_cast<unsigned char>(lineStart[k]));
            const int c2 = std::toupper(static_cast<unsigned char>(targetKey[k]));
            if (c1 != c2)
            {
                keyMatches = false;
                break;
            }
        }
        if (!keyMatches)
            continue;

        // Extract and trim value, keeping printable pure-ASCII characters.
        const char* valStart = eq + 1;
        while (valStart < lineEnd && std::isspace(static_cast<unsigned char>(*valStart)))
            ++valStart;

        const char* valEnd = lineEnd;
        while (valEnd > valStart && std::isspace(static_cast<unsigned char>(*(valEnd - 1))))
            --valEnd;

        if (valEnd <= valStart)
            return false;

        char buf[64];
        size_t outIdx = 0;
        for (const char* c = valStart; c < valEnd && outIdx + 1 < sizeof(buf); ++c)
        {
            const unsigned char uch = static_cast<unsigned char>(*c);
            if (uch >= 0x20 && uch <= 0x7E)
                buf[outIdx++] = static_cast<char>(uch);
        }
        buf[outIdx] = '\0';

        if (outIdx == 0)
            return false;

        outValue = buf;
        return true;
    }

    return false;
}
} // namespace

SCSFExport scsf_Bench13HttpBadge(SCStudyInterfaceRef sc)
{
    SCInputRef Input_EndpointUrl     = sc.Input[0];
    SCInputRef Input_RegimeKey       = sc.Input[1];
    SCInputRef Input_PollIntervalSec = sc.Input[2];
    SCInputRef Input_TimeoutSec      = sc.Input[3];

    if (sc.SetDefaults)
    {
        sc.GraphName = "Bench13: Async HTTP Regime Badge";
        sc.StudyDescription = "Polls a configurable URL every 60 seconds using Sierra Chart's non-blocking MakeHTTPRequest API and displays the parsed regime and age.";
        sc.GraphRegion = 0;
        sc.AutoLoop = 0;
        sc.UpdateAlways = 1;

        Input_EndpointUrl.Name = "Regime Endpoint URL";
        Input_EndpointUrl.SetString("http://127.0.0.1:8080/regime.txt");

        Input_RegimeKey.Name = "Response Key";
        Input_RegimeKey.SetString("REGIME");

        Input_PollIntervalSec.Name = "Poll Interval (Seconds)";
        Input_PollIntervalSec.SetInt(60);
        Input_PollIntervalSec.SetIntLimits(5, 3600);

        Input_TimeoutSec.Name = "In-Flight Timeout (Seconds)";
        Input_TimeoutSec.SetInt(30);
        Input_TimeoutSec.SetIntLimits(5, 300);

        return;
    }

    int& r_Initialized              = sc.GetPersistentInt(1);
    int& r_RequestState             = sc.GetPersistentInt(2);
    int& r_BadgeLineNumber          = sc.GetPersistentInt(3);
    SCDateTime& r_LastRequestTime   = sc.GetPersistentSCDateTime(1);
    SCDateTime& r_LastSuccessTime   = sc.GetPersistentSCDateTime(2);
    SCString& r_LatestRegime        = sc.GetPersistentSCString(1);
    SCString& r_StatusLabel         = sc.GetPersistentSCString(2);

    if (sc.LastCallToFunction)
    {
        if (r_BadgeLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_BadgeLineNumber);
            r_BadgeLineNumber = 0;
        }
        return;
    }

    if (r_Initialized == 0)
    {
        r_Initialized = 1;
        r_RequestState = HTTP_REQUEST_NOT_SENT;
        r_LastRequestTime.Clear();
        r_LastSuccessTime.Clear();
        r_LatestRegime = "NONE";
        r_StatusLabel = "INIT";
    }

    const SCDateTime nowUtc = sc.CurrentSystemDateTime;
    const int64_t nowSec = nowUtc.AsSecondsSinceBaseDate();
    const int pollIntervalSec = Input_PollIntervalSec.GetInt();
    const int timeoutSec = Input_TimeoutSec.GetInt();

    // Step 1: Process completion or timeout of an in-flight async request.
    if (r_RequestState == HTTP_REQUEST_MADE)
    {
        if (sc.HTTPRequestID != 0)
        {
            if (sc.HTTPResponse.IsEmpty() || sc.HTTPResponse.CompareNoCase(ACSIL_HTTP_REQUEST_ERROR_TEXT) == 0)
            {
                r_RequestState = HTTP_REQUEST_ERROR;
                r_StatusLabel = "HTTP_ERR";
            }
            else
            {
                SCString parsedRegime;
                if (ExtractKeyValue(sc.HTTPResponse, Input_RegimeKey.GetString(), parsedRegime))
                {
                    r_LatestRegime = parsedRegime;
                    r_LastSuccessTime = nowUtc;
                    r_RequestState = HTTP_REQUEST_RECEIVED;
                    r_StatusLabel = "OK";
                }
                else
                {
                    r_RequestState = HTTP_REQUEST_ERROR;
                    r_StatusLabel = "PARSE_ERR";
                }
            }
        }
        else if (!r_LastRequestTime.IsUnset())
        {
            const int64_t inFlightAgeSec = nowSec - r_LastRequestTime.AsSecondsSinceBaseDate();
            if (inFlightAgeSec >= static_cast<int64_t>(timeoutSec))
            {
                r_RequestState = HTTP_REQUEST_ERROR;
                r_StatusLabel = "TIMEOUT";
            }
        }
    }

    // Step 2: Launch a new async request only when no request is in flight and interval has elapsed.
    if (r_RequestState != HTTP_REQUEST_MADE)
    {
        bool shouldPoll = r_LastRequestTime.IsUnset();
        if (!shouldPoll)
        {
            const int64_t elapsedSec = nowSec - r_LastRequestTime.AsSecondsSinceBaseDate();
            if (elapsedSec >= static_cast<int64_t>(pollIntervalSec))
                shouldPoll = true;
        }

        if (shouldPoll)
        {
            const char* urlChars = Input_EndpointUrl.GetString();
            if (urlChars != nullptr && urlChars[0] != '\0')
            {
                SCString url(urlChars);
                r_LastRequestTime = nowUtc;

                if (sc.MakeHTTPRequest(url))
                {
                    r_RequestState = HTTP_REQUEST_MADE;
                    r_StatusLabel = "PENDING";
                }
                else
                {
                    r_RequestState = HTTP_REQUEST_ERROR;
                    r_StatusLabel = "SEND_ERR";
                }
            }
            else
            {
                r_RequestState = HTTP_REQUEST_ERROR;
                r_StatusLabel = "NO_URL";
            }
        }
    }

    // Step 3: Render pure-ASCII regime badge on chart.
    if (sc.HideStudy)
    {
        if (r_BadgeLineNumber != 0)
        {
            sc.DeleteACSChartDrawing(sc.ChartNumber, TOOL_DELETE_CHARTDRAWING, r_BadgeLineNumber);
            r_BadgeLineNumber = 0;
        }
        return;
    }

    SCString badgeText;
    if (r_LastSuccessTime.IsUnset())
    {
        badgeText.Format("REGIME: %s | AGE: N/A | %s",
            r_LatestRegime.GetChars(),
            r_StatusLabel.GetChars());
    }
    else
    {
        int64_t ageSec = nowSec - r_LastSuccessTime.AsSecondsSinceBaseDate();
        if (ageSec < 0)
            ageSec = 0;

        badgeText.Format("REGIME: %s | AGE: %lld s | %s",
            r_LatestRegime.GetChars(),
            static_cast<long long>(ageSec),
            r_StatusLabel.GetChars());
    }

    s_UseTool Tool;
    Tool.Clear();
    Tool.ChartNumber = sc.ChartNumber;
    Tool.DrawingType = DRAWING_TEXT;
    Tool.Region = sc.GraphRegion;
    Tool.UseRelativeVerticalValues = 1;
    Tool.BeginDateTime = SCDateTime::DAYS(2);
    Tool.BeginValue = 94.0;
    Tool.Color = (r_RequestState == HTTP_REQUEST_ERROR) ? RGB(255, 110, 110) : RGB(230, 240, 245);
    Tool.FontBackColor = RGB(20, 24, 32);
    Tool.TransparentLabelBackground = 0;
    Tool.FontFace = "Consolas";
    Tool.FontSize = 10;
    Tool.FontBold = 1;
    Tool.ReverseTextColor = 0;
    Tool.AddMethod = UTAM_ADD_OR_ADJUST;
    Tool.Text = badgeText;

    if (r_BadgeLineNumber != 0)
        Tool.LineNumber = r_BadgeLineNumber;

    if (sc.UseTool(Tool))
        r_BadgeLineNumber = Tool.LineNumber;
}
