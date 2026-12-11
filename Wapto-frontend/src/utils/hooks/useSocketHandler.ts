/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useCallback, useRef } from "react";
import { usePathname } from "next/navigation";
import { isToday, isYesterday } from "date-fns";
import { safeFormat, safeParseDate } from "../safeDate";
import { toast } from "sonner";
import { useAppDispatch, useAppSelector } from "@/src/redux/hooks";
import { chatApi, useGetRecentChatsQuery } from "@/src/redux/api/chatApi";
import { socket } from "@/src/services/socket-setup";
import { ROUTES, SOCKET } from "@/src/constants";
import { getNotificationToneUrl } from "@/src/constants/notifications";
import { ChatMessage, DateGroupedMessages, MessageGroup } from "@/src/types/components/chat";
import { useNotifications } from "./useNotifications";
import { selectChat } from "@/src/redux/reducers/messenger/chatSlice";
import { useRouter } from "next/navigation";
import { whatsappApi } from "@/src/redux/api/whatsappApi";
import { useGetWorkspacesQuery } from "@/src/redux/api/workspaceApi";
import { setWorkspace } from "@/src/redux/reducers/workspaceSlice";

export const normalizePhoneForComparison = (phone?: string | null): string => {
  if (!phone) return "";
  return String(phone).replace(/\D/g, "");
};

const groupNewMessage = (existingData: DateGroupedMessages[], newMessage: ChatMessage) => {
  let foundExisting = false;

  for (const dateGroup of existingData) {
    for (const group of dateGroup.messageGroups) {
      const idx = group.messages.findIndex((m) => {
        if (m.id === newMessage.id) return true;
        if ((m as any).wa_message_id && (newMessage as any).wa_message_id && (m as any).wa_message_id === (newMessage as any).wa_message_id) return true;

        const isTypeMatch = m.messageType === newMessage.messageType || (m.messageType === "payment_link" && newMessage.messageType === "text");

        if (m.id.startsWith("temp-") && m.direction === newMessage.direction && isTypeMatch) {
          const timeDiff = Math.abs(safeParseDate(m.createdAt).getTime() - safeParseDate(newMessage.createdAt).getTime());
          if (m.messageType === "text" && newMessage.messageType === "text") {
            return m.content === newMessage.content && timeDiff < 60000;
          }
          if (m.messageType === "payment_link") {
            return timeDiff < 60000;
          }
          return timeDiff < 60000;
        }
        return false;
      });

      if (idx !== -1) {
        if (group.messages[idx].id.startsWith("temp-")) {
          group.messages[idx] = newMessage;
          if (group.senderId === "current-user") {
            group.senderId = newMessage.sender.id;
            group.sender = newMessage.sender;
          }
        }
        foundExisting = true;
        break;
      }
    }
    if (foundExisting) break;
  }

  if (foundExisting) return;

  const msgDate = safeParseDate(newMessage.createdAt);
  const dateKey = safeFormat(msgDate, "yyyy-MM-dd");

  let dateGroup = existingData.find((g) => g.dateKey === dateKey);
  if (!dateGroup) {
    dateGroup = {
      dateKey,
      dateLabel: isToday(msgDate) ? "Today" : isYesterday(msgDate) ? "Yesterday" : safeFormat(msgDate, "MMMM dd, yyyy"),
      messageGroups: [],
    };
    existingData.push(dateGroup);
  }

  const lastGroup = dateGroup.messageGroups[dateGroup.messageGroups.length - 1];

  const isSameSender = lastGroup && (String(lastGroup.senderId) === String(newMessage.sender.id) || (lastGroup.senderId === "current-user" && newMessage.direction === "outbound"));

  if (isSameSender) {
    if (lastGroup.senderId === "current-user") {
      lastGroup.senderId = newMessage.sender.id;
      lastGroup.sender = newMessage.sender;
    }
    lastGroup.messages.push(newMessage);
    lastGroup.lastMessageTime = newMessage.createdAt;
  } else {
    const newGroup: MessageGroup = {
      senderId: newMessage.sender.id,
      sender: newMessage.sender,
      recipient: newMessage.recipient,
      messages: [newMessage],
      createdAt: newMessage.createdAt,
      lastMessageTime: newMessage.createdAt,
    };
    dateGroup.messageGroups.push(newGroup);
  }
};

export const useSocketHandler = () => {
  const dispatch = useAppDispatch();
  const pathname = usePathname();
  const { selectedChat, selectedPhoneNumberId } = useAppSelector((state) => state.chat);
  const { userSetting } = useAppSelector((state) => state.setting);
  const { isAuthenticated, user } = useAppSelector((state) => state.auth);
  const { selectedWorkspace } = useAppSelector((state) => state.workspace);
  const { sendNotification, startBlinking } = useNotifications();
  const { refetch: refetchWorkspaces } = useGetWorkspacesQuery(undefined, {
    skip: !isAuthenticated,
  });
  const router = useRouter();
  const unreadCountRef = useRef(0);

  const botFetchTimer1 = useRef<ReturnType<typeof setTimeout> | null>(null);
  const botFetchTimer2 = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recentChatsRef = useRef<any[]>([]);

  const { data: recentChatsData } = useGetRecentChatsQuery(
    {
      whatsapp_phone_number_id: selectedPhoneNumberId || undefined,
    },
    { skip: !selectedPhoneNumberId }
  );

  useEffect(() => {
    if (recentChatsData?.data) {
      recentChatsRef.current = recentChatsData.data;
    }
  }, [recentChatsData]);

  useEffect(() => {
    const handleFocus = () => {
      unreadCountRef.current = 0;
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, []);

  const updateChatArea = useCallback(
    (newMessage: ChatMessage) => {
      if (!selectedChat || !selectedPhoneNumberId) return;

      const activeContactId = selectedChat.contact?.id ? String(selectedChat.contact.id) : null;
      const activeContactNumberNorm = selectedChat.contact?.number ? normalizePhoneForComparison(selectedChat.contact.number) : "";

      const msgContactId = (newMessage as any).contact_id || (newMessage.sender as any)?.contact_id ? String((newMessage as any).contact_id || (newMessage.sender as any)?.contact_id) : null;
      const msgSenderId = String(newMessage.sender.id);
      const msgSenderPhoneNorm = normalizePhoneForComparison(newMessage.sender.id);

      const msgRecipientId = String(newMessage.recipient.id);
      const msgRecipientPhoneNorm = normalizePhoneForComparison(newMessage.recipient.id);

      const isRelevant =
        (msgContactId && activeContactId && msgContactId === activeContactId) ||
        (msgSenderId === activeContactId) ||
        (msgRecipientId === activeContactId) ||
        (msgSenderPhoneNorm && activeContactNumberNorm && msgSenderPhoneNorm === activeContactNumberNorm) ||
        (msgRecipientPhoneNorm && activeContactNumberNorm && msgRecipientPhoneNorm === activeContactNumberNorm);

      if (!isRelevant) return;

      let updated = false;

      const cacheParams = [
        { contact_id: selectedChat.contact.id, whatsapp_phone_number_id: selectedPhoneNumberId, start_date: undefined, end_date: undefined },
        { contact_id: activeContactId, whatsapp_phone_number_id: String(selectedPhoneNumberId), start_date: undefined, end_date: undefined },
      ];

      cacheParams.forEach((params) => {
        if (updated) return;
        dispatch(
          chatApi.util.updateQueryData("getMessages", params as any, (draft) => {
            if (!draft || !draft.messages) return;
            groupNewMessage(draft.messages, newMessage);
            updated = true;
          })
        );
      });
    },
    [dispatch, selectedChat, selectedPhoneNumberId]
  );

  const updateSidebar = useCallback(
    (newMessage: ChatMessage) => {
      if (!selectedPhoneNumberId) return;

      let updated = false;
      const cacheParams = [
        {
          whatsapp_phone_number_id: selectedPhoneNumberId,
          search: undefined,
          start_date: undefined,
          end_date: undefined,
          tags: undefined,
          has_notes: undefined,
        },
        {
          whatsapp_phone_number_id: String(selectedPhoneNumberId),
          search: undefined,
          start_date: undefined,
          end_date: undefined,
          tags: undefined,
          has_notes: undefined,
        },
      ];

      let foundInCache = false;

      cacheParams.forEach((params) => {
        if (updated) return;
        dispatch(
          chatApi.util.updateQueryData("getRecentChats", params as any, (draft) => {
            if (!draft || !draft.data) return;

            const targetContactId = (newMessage as any).contact_id || (newMessage.sender as any)?.contact_id ? String((newMessage as any).contact_id || (newMessage.sender as any)?.contact_id) : null;
            const targetIdentifier = newMessage.direction === "inbound" ? String(newMessage.sender.id) : String(newMessage.recipient.id);
            const targetPhoneNorm = normalizePhoneForComparison(targetIdentifier);

            const chatIndex = draft.data.findIndex((c) => {
              const cContactId = c.contact?.id ? String(c.contact.id) : null;
              const cContactPhoneNorm = c.contact?.number ? normalizePhoneForComparison(c.contact.number) : "";
              if (targetContactId && cContactId && targetContactId === cContactId) return true;
              if (String(c.contact.id) === targetIdentifier || String(c.contact.number) === targetIdentifier) return true;
              if (targetPhoneNorm && cContactPhoneNorm && targetPhoneNorm === cContactPhoneNorm) return true;
              return false;
            });

            if (chatIndex !== -1) {
              foundInCache = true;
              const chat = draft.data[chatIndex];
              const isViewing = selectedChat && (String(selectedChat.contact.id) === String(chat.contact.id) || String(selectedChat.contact.number) === String(chat.contact.number));

              if (chat.lastMessage.id === newMessage.id) {
                updated = true;
                return;
              }

              chat.lastMessage = {
                id: newMessage.id,
                content: newMessage.content || (newMessage.messageType === "text" ? "" : `[${newMessage.messageType}]`),
                messageType: newMessage.messageType,
                createdAt: newMessage.createdAt,
                unreadCount: chat.lastMessage.unreadCount,
              };

              if (!isViewing && newMessage.direction === "inbound") {
                const currentCount = parseInt(chat.lastMessage.unreadCount || "0");
                chat.lastMessage.unreadCount = (currentCount + 1).toString();
              }

              if (chatIndex > 0) {
                draft.data.splice(chatIndex, 1);
                draft.data.unshift(chat);
              }
              updated = true;
            }
          })
        );
      });

      if (!foundInCache && newMessage.direction === "inbound") {
        dispatch(chatApi.util.invalidateTags(["Chats"]));
      }
    },
    [dispatch, selectedPhoneNumberId, selectedChat]
  );

  const scheduleBotReplyFetch = useCallback(() => {
    if (botFetchTimer1.current) clearTimeout(botFetchTimer1.current);
    if (botFetchTimer2.current) clearTimeout(botFetchTimer2.current);

    botFetchTimer1.current = setTimeout(() => {
      dispatch(chatApi.util.invalidateTags(["Messages"]));
    }, 1500);
    botFetchTimer2.current = setTimeout(() => {
      dispatch(chatApi.util.invalidateTags(["Messages"]));
    }, 4000);
  }, [dispatch]);

  const handleStatusUpdate = useCallback(
    (updatedMessage: ChatMessage) => {
      const expectedOwnerId = selectedWorkspace?.user_id || user?.id;
      const isCorrectUser = !updatedMessage.user_id || updatedMessage.user_id === expectedOwnerId || updatedMessage.user_id === user?.id;
      if (!isCorrectUser) return;

      if (!selectedChat || !selectedPhoneNumberId) return;

      const activeContactId = selectedChat.contact?.id ? String(selectedChat.contact.id) : null;
      const activeContactNumberNorm = normalizePhoneForComparison(selectedChat.contact?.number);
      const msgContactId = (updatedMessage as any).contact_id || (updatedMessage.sender as any)?.contact_id
        ? String((updatedMessage as any).contact_id || (updatedMessage.sender as any)?.contact_id)
        : null;
      const msgSenderId = String(updatedMessage.sender.id);
      const msgRecipientId = String(updatedMessage.recipient.id);
      const msgSenderNorm = normalizePhoneForComparison(updatedMessage.sender.id);
      const msgRecipientNorm = normalizePhoneForComparison(updatedMessage.recipient.id);

      const isRelevant =
        (msgContactId && activeContactId && msgContactId === activeContactId) ||
        (activeContactId && (msgSenderId === activeContactId || msgRecipientId === activeContactId)) ||
        (activeContactNumberNorm && (msgSenderNorm === activeContactNumberNorm || msgRecipientNorm === activeContactNumberNorm));

      if (!isRelevant) return;

      const cacheParams = [
        { contact_id: selectedChat.contact.id, whatsapp_phone_number_id: selectedPhoneNumberId, start_date: undefined, end_date: undefined },
        { contact_id: activeContactId, whatsapp_phone_number_id: String(selectedPhoneNumberId), start_date: undefined, end_date: undefined },
      ];

      cacheParams.forEach((params) => {
        dispatch(
          chatApi.util.updateQueryData("getMessages", params as any, (draft) => {
            if (!draft || !draft.messages) return;

            for (const dateGroup of draft.messages) {
              for (const group of dateGroup.messageGroups) {
                const msg = group.messages.find(
                  (m) =>
                    m.id === updatedMessage.id ||
                    (Boolean((m as any).wa_message_id) &&
                      Boolean((updatedMessage as any).wa_message_id) &&
                      (m as any).wa_message_id === (updatedMessage as any).wa_message_id)
                );
                if (msg) {
                  msg.is_delivered = updatedMessage.is_delivered;
                  msg.delivered_at = updatedMessage.delivered_at;
                  msg.is_seen = updatedMessage.is_seen;
                  msg.seen_at = updatedMessage.seen_at;
                  msg.wa_status = updatedMessage.wa_status;
                  msg.delivery_status = updatedMessage.delivery_status;
                  if ((updatedMessage as any).wa_message_id) {
                    (msg as any).wa_message_id = (updatedMessage as any).wa_message_id;
                  }
                  return;
                }
              }
            }
          })
        );
      });
    },
    [dispatch, selectedChat, selectedPhoneNumberId, selectedWorkspace, user]
  );

  const handleMessage = useCallback(
    (newMessage: ChatMessage) => {
      const workspaceOwnerId = selectedWorkspace?.user_id ? String(selectedWorkspace.user_id) : null;
      const expectedOwnerId = workspaceOwnerId || (user?.id ? String(user.id) : null);
      try {
        const msgUserId = newMessage.user_id ? String(newMessage.user_id) : null;
        const isCorrectUser =
          !msgUserId ||
          !expectedOwnerId ||
          msgUserId === expectedOwnerId ||
          (user?.id && msgUserId === String(user.id)) ||
          (user?.role === "agent" && workspaceOwnerId && msgUserId === workspaceOwnerId);

        if (!isCorrectUser) {
          console.warn("Received message for a different user, ignoring.");
          return;
        }

        const msgPhoneId =
          (newMessage as any).whatsapp_phone_number_id != null && (newMessage as any).whatsapp_phone_number_id !== ""
            ? String((newMessage as any).whatsapp_phone_number_id)
            : null;
        const selectedPhone = selectedPhoneNumberId != null ? String(selectedPhoneNumberId) : null;
        const isCurrentPhone = !msgPhoneId || !selectedPhone || msgPhoneId === selectedPhone;

        if (isCurrentPhone) {
          updateSidebar(newMessage);
          updateChatArea(newMessage);
        } else if (newMessage.direction === "inbound") {
          dispatch(chatApi.util.invalidateTags(["Chats"]));
        }
      } catch (error) {
        console.error("Error updating chat UI from socket:", error);
      }

      if (newMessage.direction === "inbound") {
        scheduleBotReplyFetch();

        const isChatPage = pathname === ROUTES.WAChat;
        const activeContactId = selectedChat?.contact?.id ? String(selectedChat.contact.id) : null;
        const activeContactPhoneNorm = normalizePhoneForComparison(selectedChat?.contact?.number);
        const msgContactId = (newMessage as any).contact_id || (newMessage.sender as any)?.contact_id
          ? String((newMessage as any).contact_id || (newMessage.sender as any)?.contact_id)
          : null;
        const msgSenderPhoneNorm = normalizePhoneForComparison(newMessage.sender.id);
        const isCurrentChat = Boolean(
          selectedChat &&
            ((msgContactId && activeContactId && msgContactId === activeContactId) ||
              String(selectedChat.contact.id) === String(newMessage.sender.id) ||
              String(selectedChat.contact.number) === String(newMessage.sender.id) ||
              (activeContactPhoneNorm && msgSenderPhoneNorm && activeContactPhoneNorm === msgSenderPhoneNorm))
        );
        const isBackgrounded = typeof document !== "undefined" && (document.hidden || !document.hasFocus());
        const notificationSettings = userSetting?.data;
        const notificationsEnabled = notificationSettings?.notifications_enabled ?? true;
        const selectedTone = notificationSettings?.notification_tone || "default";

        if (notificationsEnabled && (!isChatPage || !isCurrentChat || isBackgrounded)) {
          unreadCountRef.current += 1;
          const countStr = unreadCountRef.current > 0 ? `(${unreadCountRef.current}) ` : "";
          const msgPreview = newMessage.content || `[${newMessage.messageType}]`;

          try {
            const toneFile = getNotificationToneUrl(selectedTone);
            const audio = new Audio(toneFile);
            audio.play().catch((e) => console.warn("Notification sound skipped by browser:", e?.message || e));
          } catch {}

          sendNotification(`New message from ${newMessage.sender.name}`, {
            body: msgPreview,
            tag: `chat-${newMessage.sender.id}`,
            renotify: true,
            onClick: () => {
              window.focus();

              const cachedChat = recentChatsRef.current?.find(
                (c: any) =>
                  (msgContactId && String(c.contact.id) === msgContactId) ||
                  String(c.contact.id) === String(newMessage.sender.id) ||
                  String(c.contact.number) === String(newMessage.sender.id) ||
                  (msgSenderPhoneNorm && normalizePhoneForComparison(c.contact.number) === msgSenderPhoneNorm)
              );

              router.push(ROUTES.WAChat);

              if (cachedChat) {
                dispatch(selectChat(cachedChat));
              } else {
                dispatch(
                  selectChat({
                    contact: {
                      id: msgContactId || newMessage.sender.id,
                      number: newMessage.sender.id,
                      name: newMessage.sender.name,
                      avatar: newMessage.sender.avatar,
                      labels: [],
                    },
                    lastMessage: {
                      id: newMessage.id,
                      content: msgPreview,
                      messageType: newMessage.messageType,
                      createdAt: newMessage.createdAt,
                      unreadCount: "0",
                    },
                  } as any)
                );
              }
            },
          } as any);

          startBlinking([`${newMessage.sender.name || "Customer"}`, `${countStr} New! ${msgPreview.length > 20 ? msgPreview.substring(0, 20) + "..." : msgPreview}`]);

          toast.info(`New message from ${newMessage.sender.name}`, {
            description: newMessage.content || `[${newMessage.messageType}]`,
            duration: 4000,
            position: "top-right",
            style: {
              background: "var(--background)",
              color: "var(--foreground)",
              border: "1px solid var(--border)",
            },
          });
        }
      }
    },
    [updateSidebar, updateChatArea, scheduleBotReplyFetch, pathname, selectedChat, sendNotification, startBlinking, dispatch, router, selectedPhoneNumberId, userSetting, selectedWorkspace, user]
  );

  const handleConnectionUpdate = useCallback(
    async (data: any) => {
      const expectedOwnerId = selectedWorkspace?.user_id || user?.id;
      const isCorrectUser = !data.user_id || data.user_id === expectedOwnerId || data.user_id === user?.id;
      if (!isCorrectUser) return;

      dispatch(
        whatsappApi.util.updateQueryData("getBaileysQRCode", data.waba_id, (draft) => {
          if (draft) {
            draft.data = {
              qr_code: data.qr_code || draft.data?.qr_code,
              status: data.status,
            };
          }
        })
      );

      if (data.status === "connected") {
        toast.success("WhatsApp connected successfully!");
      }
      // else if (data.status === "qr_timeout" && pathname == ROUTES.WABAConnection) {
      //   toast.error("QR Code expired. Please refresh.");
      // }
      else if (data.status === "disconnected") {
        toast.error("Connection failed or logged out.");
      }

      try {
        const { data: updatedWorkspaces } = await refetchWorkspaces();
        if (updatedWorkspaces?.data) {
          const currentWs = updatedWorkspaces.data.find((ws: any) => ws._id === selectedWorkspace?._id);
          if (currentWs && (currentWs.connection_status !== selectedWorkspace?.connection_status || currentWs.waba_id !== selectedWorkspace?.waba_id)) {
            dispatch(setWorkspace(currentWs));
          }
        }
      } catch (error) {
        console.error("Failed to refetch workspaces after connection update:", error);
      }
    },
    [dispatch, refetchWorkspaces, selectedWorkspace]
  );

  const hasConnectedOnceRef = useRef(socket.connected);

  useEffect(() => {
    const handleReconnectSync = () => {
      if (hasConnectedOnceRef.current) {
        dispatch(chatApi.util.invalidateTags(["Chats", "Messages"]));
      }
      hasConnectedOnceRef.current = true;
    };

    socket.on("connect", handleReconnectSync);
    socket.on(SOCKET.Listeners.Whatsapp_Message, handleMessage);
    socket.on(SOCKET.Listeners.Whatsapp_Status, handleStatusUpdate);
    socket.on(SOCKET.Listeners.Whatsapp_Connection_Update, handleConnectionUpdate);

    return () => {
      socket.off("connect", handleReconnectSync);
      socket.off(SOCKET.Listeners.Whatsapp_Message, handleMessage);
      socket.off(SOCKET.Listeners.Whatsapp_Status, handleStatusUpdate);
      socket.off(SOCKET.Listeners.Whatsapp_Connection_Update, handleConnectionUpdate);
    };
  }, [dispatch, handleMessage, handleStatusUpdate, handleConnectionUpdate]);

  useEffect(() => {
    return () => {
      if (botFetchTimer1.current) clearTimeout(botFetchTimer1.current);
      if (botFetchTimer2.current) clearTimeout(botFetchTimer2.current);
    };
  }, []);
};
