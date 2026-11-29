import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getOrderAlertPrefs,
  saveOrderAlertPrefs,
  sendTestOrderAlert,
  type OrderAlertPrefs,
} from "@/lib/actions/order-alerts";

const KEY = ["admin", "order-alerts"] as const;

export const useOrderAlertPrefs = () =>
  useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<OrderAlertPrefs> => {
      const res = await getOrderAlertPrefs();
      if (!res.ok) throw new Error(res.error);
      return res.prefs;
    },
    staleTime: 30_000,
  });

export const useSaveOrderAlertPrefs = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      emailEnabled: boolean;
      smsEnabled: boolean;
      whatsappEnabled: boolean;
      phone: string;
    }) => {
      const res = await saveOrderAlertPrefs({ data: input });
      if (!res.ok) throw new Error(res.error);
      return res;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
};

export const useSendTestOrderAlert = () =>
  useMutation({
    mutationFn: async (channel: "email" | "sms" | "whatsapp") => {
      const res = await sendTestOrderAlert({ data: { channel } });
      if (!res.ok) throw new Error(res.error);
    },
  });
