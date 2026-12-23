import { useAppSelector } from "../redux/hooks";
import { useMemo, useCallback } from "react";
import { MENUITEMS } from "@/src/data/SidebarList";
import { ROUTES } from "../constants";

export const usePermissions = () => {
  const { permissions, isAuthenticated, user } = useAppSelector((state) => state.auth);

  const flatPermissions = useMemo(() => {
    const slugs: string[] = [];
    permissions.forEach((group) => {
      group.submodules.forEach((sub) => {
        slugs.push(sub.slug);
      });
    });
    return slugs;
  }, [permissions]);

  const hasPermission = useCallback(
    (slug: string | undefined, overridePermissions?: string[]): boolean => {
      if (!isAuthenticated) return false;
      if (!slug) return true;

      if (user?.role === "super_admin") {
        return true;
      }

      const perms = overridePermissions || flatPermissions;
      return perms.includes(slug);
    },
    [isAuthenticated, user?.role, flatPermissions]
  );

  const hasAnyPermission = useCallback(
    (slugs: string[] | undefined): boolean => {
      if (!isAuthenticated) return false;
      if (!slugs || slugs.length === 0) return true;

      if (user?.role === "super_admin") return true;

      return slugs.some((slug) => flatPermissions.includes(slug));
    },
    [isAuthenticated, user?.role, flatPermissions]
  );

  const hasModulePermission = useCallback(
    (moduleName: string): boolean => {
      if (!isAuthenticated) return false;
      if (user?.role === "super_admin") return true;

      return permissions.some((p) => p.module === moduleName);
    },
    [isAuthenticated, user?.role, permissions]
  );

  const getFirstAvailableRoute = useCallback(
    (overridePermissions?: string[]): string => {
      const baseRole = String(user?.role || "").toLowerCase();
      const roleKey = String(user?.role_key || "").toLowerCase();
      if (baseRole !== "user" && baseRole !== "super_admin") {
        if (roleKey === "jathre_volunteer") return ROUTES.JathreSahayaka;
        if (roleKey === "police") return ROUTES.JathrePolice;
        if (roleKey === "bbmp" || roleKey === "nagarasabha") return ROUTES.JathreBbmp;
      }

      if (hasPermission("view.dashboard", overridePermissions)) return ROUTES.Dashboard;

      const sortedItems = [...MENUITEMS].sort((a, b) => a.order - b.order);
      for (const item of sortedItems) {
        if (!item.permission || hasPermission(item.permission, overridePermissions)) {
          return item.path;
        }
      }
      
      return ROUTES.Workspace; // Fallback to workspace selection if no menu items are available
    },
    [hasPermission, user?.role_key]
  );

  const isRoutePermitted = useCallback(
    (pathname: string, overridePermissions?: string[]): boolean => {
      const baseRole = String(user?.role || "").toLowerCase();
      const roleKey = String(user?.role_key || "").toLowerCase();
      if (baseRole !== "user" && baseRole !== "super_admin") {
        if (roleKey === "jathre_volunteer") {
          return (
            pathname === ROUTES.JathreSahayaka ||
            pathname === ROUTES.WAChat ||
            pathname.startsWith(ROUTES.WAChat + "/") ||
            pathname === ROUTES.Workspace
          );
        }
        if (roleKey === "police") {
          return (
            pathname === ROUTES.JathrePolice ||
            pathname === ROUTES.WAChat ||
            pathname.startsWith(ROUTES.WAChat + "/") ||
            pathname === ROUTES.Workspace
          );
        }
        if (roleKey === "bbmp" || roleKey === "nagarasabha") {
          return (
            pathname === ROUTES.JathreBbmp ||
            pathname === ROUTES.WAChat ||
            pathname.startsWith(ROUTES.WAChat + "/") ||
            pathname === ROUTES.Workspace
          );
        }
      }

      if (pathname === "/" || pathname === ROUTES.Dashboard) {
        return hasPermission("view.dashboard", overridePermissions);
      }

      const matchingItem = MENUITEMS.find((item) => pathname === item.path || pathname.startsWith(item.path + "/"));

      if (matchingItem) {
        if (matchingItem.roles && !matchingItem.roles.includes(user?.role || "")) {
          return false;
        }

        if (!matchingItem.permission) return true;
        return hasPermission(matchingItem.permission, overridePermissions);
      }

      return true;
    },
    [hasPermission, user?.role, user?.role_key]
  );

  return {
    permissions,
    flatPermissions,
    hasPermission,
    hasAnyPermission,
    hasModulePermission,
    getFirstAvailableRoute,
    isRoutePermitted,
    isAuthenticated,
  };
};
