import type { AccountDetails } from '../../../../types';
import { Text, View } from "@react-pdf/renderer";
import { currencyList } from "../../../../lib/currency";
import { formatWalletBalance } from "../../../../lib/invoiceCalculations";
import { pdfContainers, pdfTypography } from "../../../../lib/pdfStyles";

const accountDetailRows: { label: string; value: keyof AccountDetails }[] = [
  { label: "Current Wallet Balance", value: "currentWalletBalance" },
  {
    label: "Remaining Accelerated Traffic",
    value: "remainingAcceleratedTraffic",
  },
  { label: "Account Status", value: "accountStatus" },
];

export const AccountDetailsPdf = ({
  currency = "INR",
  ...details
}: AccountDetails & { currency?: string }) => {
  const normalizedCurrency = (currency || "INR").toLowerCase();
  const currencyDetails = currencyList.find(
    (currencyDetails) =>
      currencyDetails.value.toLowerCase() === normalizedCurrency
  )?.details;
  const walletBalance = formatWalletBalance(
    details.currentWalletBalance,
    currencyDetails?.currencySymbol
  );

  return (
    <View style={pdfContainers.AccountDetails}>
      <Text style={{ ...pdfTypography.title, marginBottom: 8 }}>
        Account Usage
      </Text>
      {accountDetailRows.map(({ label, value }) => (
        <View key={value} style={{ marginBottom: 6 }}>
          <Text style={{ ...pdfTypography.description, fontSize: 9 }}>
            {label}
          </Text>
          <Text style={{ fontSize: 11, fontWeight: "medium", color: "#374151" }}>
            {value === "currentWalletBalance"
              ? walletBalance || "—"
              : details[value] || "—"}
          </Text>
        </View>
      ))}
    </View>
  );
};
