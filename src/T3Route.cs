using System;
using System.Collections.Generic;

namespace AntigravityPet
{
    // Pure routing/display rules shared by the overlay and the Windows test harness.
    public static class T3Route
    {
        public static bool IsT3Conversation(string conversationId)
        {
            if (string.IsNullOrWhiteSpace(conversationId)) return false;
            string id = conversationId.Trim();
            if (!id.StartsWith("t3:", StringComparison.OrdinalIgnoreCase)) return false;
            int offset = 3;
            if (id.Length >= offset + 4 &&
                string.Compare(id, offset, "mcp:", 0, 4, StringComparison.OrdinalIgnoreCase) == 0)
            {
                offset += 4;
            }
            return id.Length == offset + 36 && IsUuid(id, offset);
        }

        private static bool IsUuid(string value, int offset)
        {
            for (int i = 0; i < 36; i++)
            {
                char c = value[offset + i];
                if (i == 8 || i == 13 || i == 18 || i == 23)
                {
                    if (c != '-') return false;
                }
                else if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')))
                {
                    return false;
                }
            }
            return true;
        }

        // Returns the validated id expected by dispatch.mjs (UUID or mcp:UUID), or null.
        public static string T3ThreadId(string conversationId)
        {
            if (!IsT3Conversation(conversationId)) return null;
            string id = conversationId.Trim().Substring(3);
            if (id.StartsWith("mcp:", StringComparison.OrdinalIgnoreCase))
            {
                id = "mcp:" + id.Substring(4);
            }
            return id.ToLowerInvariant();
        }

        public static string ResolveOpenTarget(string conversationId, string lastConversationId)
        {
            string targetId = string.IsNullOrWhiteSpace(conversationId)
                ? (lastConversationId ?? "")
                : conversationId;
            targetId = targetId.Trim();
            if (string.Equals(targetId, "preview", StringComparison.OrdinalIgnoreCase))
            {
                targetId = (lastConversationId ?? "").Trim();
            }
            return targetId;
        }

        public static bool IsMalformedOrServiceT3Id(string conversationId)
        {
            if (string.IsNullOrWhiteSpace(conversationId)) return false;
            string id = conversationId.Trim();
            if (string.Equals(id, "t3-dispatch", StringComparison.OrdinalIgnoreCase)) return true;
            return id.StartsWith("t3:", StringComparison.OrdinalIgnoreCase) && !IsT3Conversation(id);
        }

        // Returns "t3", "ignore", or "antigravity".
        public static string ClassifyOpenTarget(string conversationId, string lastConversationId)
        {
            string targetId = ResolveOpenTarget(conversationId, lastConversationId);
            if (IsT3Conversation(targetId)) return "t3";
            if (IsMalformedOrServiceT3Id(targetId)) return "ignore";
            return "antigravity";
        }

        // Clicking a bubble or card may dismiss Ready/Blocked for that specific task,
        // but must never clear NeedsInput while a runtime request is still pending.
        public static bool ShouldDismissReminderOnClick(string state)
        {
            if (string.IsNullOrWhiteSpace(state)) return false;
            string s = state.Trim().ToLowerInvariant();
            return s == "ready" || s == "blocked";
        }

        public static string GetCurrentT3ConversationId(string activeConversationId, string lastConversationId)
        {
            if (IsT3Conversation(activeConversationId)) return activeConversationId.Trim();
            if (IsT3Conversation(lastConversationId)) return lastConversationId.Trim();
            return null;
        }

        public static string GetQuickDispatchLabel(string title, string conversationId)
        {
            string cleanTitle = string.IsNullOrWhiteSpace(title) ? "T3 agent" : title.Trim();
            return cleanTitle + " · " + ShortId(conversationId);
        }

        private static string ShortId(string conversationId)
        {
            string id = (conversationId ?? "").Trim();
            bool mcp = id.StartsWith("t3:mcp:", StringComparison.OrdinalIgnoreCase) ||
                       id.StartsWith("mcp:", StringComparison.OrdinalIgnoreCase);
            if (id.StartsWith("t3:", StringComparison.OrdinalIgnoreCase)) id = id.Substring(3);
            if (id.StartsWith("mcp:", StringComparison.OrdinalIgnoreCase)) id = id.Substring(4);
            string tail = id.Length <= 8 ? id : id.Substring(id.Length - 8);
            return mcp ? ("mcp:" + tail) : tail;
        }

        public static string[] BuildUniqueLabels(string[] titles, string[] conversationIds)
        {
            int count = conversationIds == null ? 0 : conversationIds.Length;
            string[] labels = new string[count];
            Dictionary<string, int> used = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < count; i++)
            {
                string title = titles != null && i < titles.Length ? titles[i] : null;
                string cid = conversationIds[i] ?? "";
                string label = GetQuickDispatchLabel(title, cid);
                if (used.ContainsKey(label))
                {
                    label = (string.IsNullOrWhiteSpace(title) ? "T3 agent" : title.Trim()) + " · " + cid;
                    if (used.ContainsKey(label))
                    {
                        int n = 2;
                        string candidate = label + " (" + n + ")";
                        while (used.ContainsKey(candidate))
                        {
                            n++;
                            candidate = label + " (" + n + ")";
                        }
                        label = candidate;
                    }
                }
                used[label] = 1;
                labels[i] = label;
            }
            return labels;
        }
    }
}
