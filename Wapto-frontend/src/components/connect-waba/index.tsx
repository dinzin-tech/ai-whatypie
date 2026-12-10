/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { Badge } from "@/src/elements/ui/badge";
import { Button } from "@/src/elements/ui/button";
import { Card, CardContent } from "@/src/elements/ui/card";
import { useEnabledConnectionMethods } from "@/src/hooks/useEnabledConnectionMethods";
import type { IntegrateWabaTab } from "@/src/lib/connection-methods";
import { cn } from "@/src/lib/utils";
import { useConnectionMutation } from "@/src/redux/api/whatsappApi";
import { useGetWorkspacesQuery } from "@/src/redux/api/workspaceApi";
import { useAppDispatch, useAppSelector } from "@/src/redux/hooks";
import { setWorkspace } from "@/src/redux/reducers/workspaceSlice";
import { ROUTES } from "@/src/constants";
import { useEmbeddedSignup } from "@/src/utils/hooks/useEmbeddedSignup";
import { ExternalLink, Link2, MessageCircle, Plug } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import ManualConnectionKeys from "./ManualConnectionKeys";
import QRCodeConnection from "./QRCodeConnection";
import WabaSetupGuide from "./WabaSetupGuide";
import WebhookConfiguration from "./WebhookConfiguration";

const ConnectWABA = () => {
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");

  const { hasAny, defaultTab, isEnabled, isTabEnabled } = useEnabledConnectionMethods();

  const [isLoading, setIsLoading] = useState(false);
  const [connection] = useConnectionMutation();
  const { selectedWorkspace } = useAppSelector((state: any) => state.workspace);
  const { data: workspacesData, refetch: refetchWorkspaces } = useGetWorkspacesQuery();
  const dispatch = useAppDispatch();

  const latestWorkspace = workspacesData?.data?.find((ws: any) => ws._id === selectedWorkspace?._id);
  const isBaileys = (latestWorkspace?.waba_type || selectedWorkspace?.waba_type) === "baileys";
  const currentStatus = latestWorkspace?.connection_status || selectedWorkspace?.connection_status;
  const currentWabaId = latestWorkspace?.waba_id || selectedWorkspace?.waba_id;

  const isConnected = isBaileys ? !!currentWabaId && currentStatus === "connected" : !!currentWabaId;

  const resolveInitialTab = (): IntegrateWabaTab => {
    if (tabParam === "manual" && isTabEnabled("manual")) return "manual";
    if (tabParam === "qrcode" && isTabEnabled("qrcode")) return "qrcode";
    if (defaultTab) return defaultTab;
    return "manual";
  };

  const [activeTab, setActiveTab] = useState<IntegrateWabaTab>(resolveInitialTab);

  useEffect(() => {
    if (!hasAny) return;
    if (tabParam === "manual" && isTabEnabled("manual")) {
      setActiveTab("manual");
      return;
    }
    if (tabParam === "qrcode" && isTabEnabled("qrcode")) {
      setActiveTab("qrcode");
      return;
    }
    if (!isTabEnabled(activeTab) && defaultTab) {
      setActiveTab(defaultTab);
    }
  }, [tabParam, hasAny, activeTab, defaultTab, isTabEnabled]);

  const showManualTab = isEnabled("manual");
  const showQrTab = isEnabled("qr_scan");
  const showEmbedded = isEnabled("embedded_signup");
  const showTabbedSection = showManualTab || showQrTab;

  const handleFinish = useCallback(
    async (code: string, signupData: any) => {
      try {
        setIsLoading(true);

        const response: any = await connection({
          code,
          signupData,
          workspace_id: selectedWorkspace?._id,
        }).unwrap();

        if (response.success) {
          if (response.webhook_subscription_failed) {
            toast.warning(response.warning || "WhatsApp connected, but webhook subscription failed. Incoming messages may not arrive until subscribed.");
          }
          const { data: updatedWorkspaces } = await refetchWorkspaces();
          if (updatedWorkspaces?.data) {
            const currentWs = updatedWorkspaces.data.find((ws: any) => ws._id === selectedWorkspace?._id);
            if (currentWs) {
              dispatch(setWorkspace(currentWs));
            }
          }
        }
      } finally {
        setIsLoading(false);
      }
    },
    [connection, selectedWorkspace, refetchWorkspaces, dispatch],
  );

  const { startSignup, fbReady } = useEmbeddedSignup(handleFinish);

  if (!hasAny) {
    return (
      <div className="p-4 sm:p-8 max-w-350! mx-auto space-y-6 sm:space-y-10 animate-in fade-in duration-500">
        <div className="flex items-center gap-3">
          <div className="p-2 border border-(--light-border) rounded-lg bg-(--light-primary) dark:bg-(--card-color) dark:border-(--card-border-color)">
            <Plug className="text-primary" size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-primary">{t("waba_connection")}</h1>
            <p className="text-xs text-slate-500 dark:text-gray-400 mt-0.5">{t("connect_waba_desc")}</p>
          </div>
        </div>
        <Card className="border-gray-100 dark:bg-(--card-color) dark:border-(--card-border-color)">
          <CardContent className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t(
              "no_connection_methods_enabled",
              "No connection methods are currently enabled. Contact your administrator.",
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-350! mx-auto space-y-6 sm:space-y-10 animate-in fade-in duration-500">
      <div className="flex items-center gap-3">
        <div className="p-2 border border-(--light-border) rounded-lg bg-(--light-primary) dark:bg-(--card-color) dark:border-(--card-border-color)">
          <Plug className="text-primary" size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-primary">{t("waba_connection")}</h1>
          <p className="text-xs text-slate-500 dark:text-gray-400 mt-0.5">{t("connect_waba_desc")}</p>
        </div>
      </div>

      <div className="space-y-10">
        <div className="space-y-8">
          <div className={cn("grid grid-cols-1 gap-6", showEmbedded ? "md:grid-cols-2" : "md:grid-cols-1")}>
            {showEmbedded && (
              <Card className="border-gray-100 dark:bg-(--card-color) dark:border-(--card-border-color) shadow-sm hover:shadow-md transition-all duration-300 overflow-hidden">
                <CardContent className="sm:p-6 p-4">
                  <div className="flex justify-between items-start mb-6">
                    <div className="w-12 h-12 rounded-lg bg-green-50 dark:bg-(--dark-sidebar) flex items-center justify-center text-primary shadow-inner">
                      <MessageCircle size={28} />
                    </div>
                    {isConnected ? (
                      <Badge
                        variant="success"
                        className="px-2.5 py-1 gap-1.5 flex items-center bg-green-50 dark:bg-(--page-body-bg) dark:border-(--card-border-color) dark:hover:bg-(--table-hover) text-primary border-green-100"
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse" />
                        {t("connected")}
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="px-2.5 py-1 gap-1.5 dark:bg-(--dark-body) flex items-center">
                        {t("not_connected")}
                      </Badge>
                    )}
                  </div>

                  <div className="space-y-2 mb-8">
                    <h3 className="text-xl font-bold text-gray-900 dark:text-gray-300">{t("whatsapp_business")}</h3>
                    <p className="text-gray-500 text-sm leading-relaxed line-clamp-2 dark:text-gray-400">
                      {t("whatsapp_business_desc")}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <Button
                      variant="outline"
                      className="w-full h-11 font-semibold border-gray-200 hover:bg-gray-50 hover:text-gray-900 dark:border-none dark:hover:text-amber-50"
                      onClickCapture={() => router.push(ROUTES.WABAPhoneNumbers)}
                      disabled={!isConnected}
                    >
                      <ExternalLink className="mr-2" size={16} />
                      {t("manage")}
                    </Button>
                    <Button
                      className="w-full h-11 font-semibold shadow-lg dark:text-amber-50 shadow-primary/20"
                      onClick={startSignup}
                      disabled={!fbReady || !!isConnected || isLoading}
                    >
                      <Link2 className="mr-2" size={16} />
                      {isLoading ? t("connecting") : isConnected ? t("connected") : t("connect")}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            <WebhookConfiguration />
          </div>

          {showTabbedSection && (
            <div className="bg-white dark:bg-(--card-color) border border-gray-100 dark:border-(--card-border-color) rounded-lg overflow-hidden shadow-sm">
              {(showManualTab && showQrTab) && (
                <div className="flex [@media(max-width:395px)]:flex-col border-b border-gray-100 dark:border-(--card-border-color)">
                  {showManualTab && (
                    <button
                      onClick={() => setActiveTab("manual")}
                      className={cn(
                        "flex-1 py-4 text-sm font-bold transition-all border-b-2",
                        activeTab === "manual"
                          ? "text-primary border-primary bg-primary/5"
                          : "text-gray-400 border-transparent hover:text-gray-600 dark:hover:text-gray-200",
                      )}
                    >
                      {t("manual_cloud_api")}
                    </button>
                  )}
                  {showQrTab && (
                    <button
                      onClick={() => setActiveTab("qrcode")}
                      className={cn(
                        "flex-1 py-4 text-sm font-bold transition-all border-b-2",
                        activeTab === "qrcode"
                          ? "text-primary border-primary bg-primary/5"
                          : "text-gray-400 border-transparent hover:text-gray-600 dark:hover:text-gray-200",
                      )}
                    >
                      {t("connect_via_qr")}
                    </button>
                  )}
                </div>
              )}

              <div className="p-0 animate-in fade-in slide-in-from-bottom-2 duration-300">
                {showManualTab && (!showQrTab || activeTab === "manual") ? (
                  <ManualConnectionKeys isDisabled={!!isConnected} />
                ) : showQrTab ? (
                  <QRCodeConnection isDisabled={!!isConnected} />
                ) : null}
              </div>
            </div>
          )}
        </div>

        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700">
          <WabaSetupGuide isConnected={!!isConnected} />
        </div>
      </div>
    </div>
  );
};

export default ConnectWABA;
