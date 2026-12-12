"use client";

import { Button } from "@/src/elements/ui/button";
import { Switch } from "@/src/elements/ui/switch";
import { useTogglePlanWebsiteMutation } from "@/src/redux/api/planApi";
import ConfirmModal from "@/src/shared/ConfirmModal";
import { PlanCardProps } from "@/src/types/components";
import { Check, Globe, Pencil, Trash2, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useAppSelector } from "@/src/redux/hooks";
import { numericFeatures, booleanFeatures } from "@/src/data/Plans";
import { PlanFeatures } from "@/src/types/store";
import { ROUTES } from "../../constants";
import Can from "../shared/Can";

const PlanCard = ({ plan, onDelete, isLoading, isHighlighted }: PlanCardProps) => {
  const router = useRouter();
  const { t } = useTranslation();
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [toggleWebsite, { isLoading: togglingWebsite }] = useTogglePlanWebsiteMutation();
  const settings = useAppSelector((state) => state.settings.data);
  const defaultCurrencyCode = settings?.default_currency?.code || "USD";

  const handleToggleWebsite = async (checked: boolean) => {
    try {
      await toggleWebsite({ id: plan._id, show_on_website: checked }).unwrap();
      toast.success(checked ? "Plan is now shown on whatypie.in" : "Plan hidden from whatypie.in");
    } catch {
      toast.error("Failed to update website visibility");
    }
  };

  const handleDeleteClick = () => {
    setDeleteId(plan._id);
  };

  const handleEditClick = () => {
    router.push(`${ROUTES.ManagePlansEdit}/${plan._id}`);
  };

  const handleConfirmDelete = () => {
    if (deleteId) {
      onDelete(deleteId);
      setDeleteId(null);
    }
  };

  const formatPrice = (price: number, currency: string = defaultCurrencyCode) => {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency,
      minimumFractionDigits: 0,
    }).format(price);
  };

  const getBillingCycleDays = (cycle: string, trialDays: number) => {
    if (trialDays > 0) {
      return t("plan_billing_trial", { days: trialDays });
    }
    switch (cycle) {
      case "monthly":
        return t("plan_billing_per_month");
      case "yearly":
        return t("plan_billing_per_year");
      case "lifetime":
        return t("plan_billing_lifetime");
      case "free Trial":
        return t("plan_free_trial");
      default:
        return "";
    }
  };

  const getFeaturesList = () => {
    return numericFeatures
      .map((feature) => {
        const value = plan.features[feature.id as keyof PlanFeatures];
        if (value === undefined || value === null) return null;

        const label = t(`plan_features_${feature.id}`);
        // Remove everything after "(" in the label if it exists (e.g. "Contacts (0 = unlimited)")
        const cleanLabel = label.split("(")[0].trim();
        const displayValue = value === 0 ? t("plan_features_unlimited") || "Unlimited" : value;
        return `${displayValue} ${cleanLabel}`;
      })
      .filter(Boolean) as string[];
  };

  const getCapabilitiesList = () => {
    return booleanFeatures.filter((feature) => !!plan.features[feature.id as keyof PlanFeatures]).map((feature) => t(`plan_features_${feature.id}`));
  };

  const features = getFeaturesList();
  const capabilities = getCapabilitiesList();

  return (
    <>
      <div
        className={`
        relative bg-white dark:bg-(--card-color) rounded-lg border p-6 transition-all duration-500 flex flex-col h-full w-full ring-1 ring-(--text-green-primary)
        ${isHighlighted ? "" : "border-slate-200 dark:border-(--card-border-color)"}
        ${plan.is_featured && !isHighlighted ? "border-(--text-green-primary) shadow-sm" : ""}
      `}
      >
        {plan.is_featured && (
          <div className="absolute -top-3 sm:-top-4 left-1/2 -translate-x-1/2 z-10">
            <span className="flex items-center gap-1 px-3 sm:px-4 py-1 sm:py-1.5 bg-(--text-green-primary) text-white text-xs sm:text-sm font-semibold rounded-full shadow-lg whitespace-nowrap">
              <Zap className="w-3 h-3 sm:w-4 sm:h-4" />
              <span className="hidden xs:inline sm:inline">{t("plan_most_popular")}</span>
              <span className="xs:hidden sm:hidden">{t("plan_popular")}</span>
            </span>
          </div>
        )}

        {/* Plan Header */}
        <div className="text-center mb-6">
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mb-2">{plan.name}</h3>
          <p className="text-slate-600 dark:text-slate-400 text-sm mb-4">{plan.description || t("plan_perfect_plan")}</p>
          <div className="flex items-baseline justify-center gap-1">
            <span className="text-4xl font-medium text-slate-900 dark:text-white">{plan.currency.symbol}</span>
            <span className="text-5xl font-bold text-slate-900 dark:text-white">{formatPrice(plan.price, plan.currency.code).replace(/[^0-9.,]/g, "")}</span>
            <span className="text-slate-600 dark:text-slate-400">{getBillingCycleDays(plan.billing_cycle, plan.trial_days)}</span>
          </div>
          {plan.original_price && plan.original_price > plan.price && <p className="text-sm text-slate-400 dark:text-slate-500 mt-1 line-through">{formatPrice(plan.original_price, plan.currency.code)}</p>}
        </div>

        {/* Usage Limits Section */}
        <div className="mb-6">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">{t("plan_usage_limits")}</h4>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-3">
            {features.map((feature, index) => (
              <li key={index} className="flex items-start gap-1">
                <div className={`mt-0.5 w-4 h-4 rounded-full flex items-center justify-center ${plan.is_featured ? "bg-emerald-100 dark:bg-emerald-900/20" : "bg-emerald-100 dark:bg-emerald-900/20"}`}>
                  <Check className={`w-2 h-2 ${plan.is_featured ? "text-(--text-green-primary) dark:text-(--text-green-primary)" : "text-(--text-green-primary) dark:text-(--text-green-primary)"}`} />
                </div>
                <span className="text-sm text-slate-700 dark:text-slate-300">{feature}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Capabilities Section */}
        <div className="mb-6">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-3">{t("plan_capabilities")}</h4>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-3">
            {capabilities.map((feature, index) => (
              <li key={index} className="flex items-start gap-3">
                <div className={`mt-0.5 w-4 h-4 rounded-full flex items-center justify-center ${plan.is_featured ? "bg-emerald-100 dark:bg-emerald-900/20" : "bg-emerald-100 dark:bg-emerald-900/20"}`}>
                  <Check className={`w-2 h-2 ${plan.is_featured ? "text-(--text-green-primary) dark:text-(--text-green-primary)" : "text-(--text-green-primary) dark:text-(--text-green-primary)"}`} />
                </div>
                <span className="text-sm text-slate-700 dark:text-slate-300">{feature}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Website Visibility Toggle */}
        <div
          className="mb-4 px-3 py-2 rounded-lg border border-slate-100 dark:border-(--card-border-color) bg-slate-50/70 dark:bg-(--dark-body) flex items-center justify-between gap-2"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Globe className={`w-4 h-4 shrink-0 ${plan.show_on_website ? "text-(--text-green-primary)" : "text-slate-400"}`} />
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300 truncate">
              {plan.show_on_website ? "Shown on whatypie.in" : "Hidden on website"}
            </span>
          </div>
          <Can permission="update.plans">
            <Switch
              checked={Boolean(plan.show_on_website)}
              disabled={togglingWebsite}
              onCheckedChange={handleToggleWebsite}
            />
          </Can>
        </div>

        {/* Action Buttons */}
        <div className="flex gap-3 mt-auto flex-wrap">
          <Can permission="update.plans">
            <Button onClick={handleEditClick} disabled={isLoading} className={`shadow-none bg-transparent flex-1 px-4.5 py-5 rounded-lg font-semibold transition-all flex items-center justify-center ${plan.is_featured ? "bg-(--text-green-primary) text-white shadow-md hover:shadow-lg" : "bg-primary text-white"}`}>
              <Pencil className="w-4 h-4 mr-2" />
              {t("plan_update_button")}
            </Button>
          </Can>
          <Can permission="delete.plans">
            <Button onClick={handleDeleteClick} disabled={isLoading} className="shadow-none bg-red-100 flex-1 px-4.5 py-5 rounded-lg font-semibold dark:bg-red-900/20 text-red-600 dark:text-red-400 hover:bg-red-200 dark:hover:bg-red-800/30 transition-colors flex items-center justify-center">
              <Trash2 className="w-4 h-4 mr-2" />
              {t("common_delete")}
            </Button>
          </Can>
        </div>
      </div>

      <ConfirmModal
        isOpen={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={handleConfirmDelete}
        isLoading={isLoading}
        title={t("plan_delete")}
        subtitle={t("common_delete_confirmation", {
          item: t("nav_manage_plan"),
        })}
        confirmText={t("common_delete")}
        cancelText={t("common_cancel")}
        variant="danger"
        loadingText={t("common_deleting")}
      />
    </>
  );
};

export default PlanCard;
