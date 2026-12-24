import type { PaymentDetails } from '../../../../types';
/* eslint-disable jsx-a11y/alt-text */
import React from "react";
import { Image, Text, View } from "@react-pdf/renderer";
import { currencyList } from "../../../../lib/currency";
import { pdfTypography, pdfUtils } from "../../../../lib/pdfStyles";

interface PaymentDetailsPdfProps extends PaymentDetails {
  countryImageUrl: string;
}

export const PaymentDetailsPdf: React.FC<PaymentDetailsPdfProps> = ({
  bankName,
  accountNumber,
  accountName,
  routingCode,
  swiftCode,
  ifscCode,
  currency = "INR",
  countryImageUrl,
}) => {
  const currencyDetails = currencyList.find(
    (currencyDetail) =>
      currencyDetail.value.toLowerCase() === (currency || "INR").toLowerCase()
  )?.details;

  return (
    <View
      style={{
        display: "flex",
        flexDirection: "row",
      }}
    >
      <View
        style={{
          flex: 1,
          paddingLeft: 40,
          paddingRight: 12,
          paddingTop: 10,
          paddingBottom: 6,
          flexDirection: "column",
          fontFamily: "Ioskeley Mono",
        }}
      >
        <Text style={{ paddingBottom: 8, ...pdfTypography.title }}>
          Bank Details
        </Text>
        <View style={{ flexDirection: "column", gap: 5 }}>
          <View style={{ ...pdfUtils.flexRowItemCenter, gap: 8 }}>
            <Text
              style={{
                ...pdfTypography.paymentTitle,
                width: 112,
                flexShrink: 0,
              }}
            >
              Bank Name
            </Text>
            <Text
              style={{
                flex: 1,
                ...pdfTypography.itemDescription,
              }}
            >
              {bankName ? bankName : "-"}
            </Text>
          </View>
          <View style={{ ...pdfUtils.flexRowItemCenter, gap: 8 }}>
            <Text
              style={{
                ...pdfTypography.paymentTitle,
                width: 112,
                flexShrink: 0,
              }}
            >
              Account Number
            </Text>
            <Text
              style={{
                flex: 1,
                ...pdfTypography.itemDescription,
              }}
            >
              {accountNumber ? accountNumber : "-"}
            </Text>
          </View>
          <View style={{ ...pdfUtils.flexRowItemCenter, gap: 8 }}>
            <Text
              style={{
                ...pdfTypography.paymentTitle,
                width: 112,
                flexShrink: 0,
              }}
            >
              Account Name
            </Text>
            <Text
              style={{
                flex: 1,
                ...pdfTypography.itemDescription,
              }}
            >
              {accountName ? accountName : "-"}
            </Text>
          </View>
          <View style={{ ...pdfUtils.flexRowItemCenter, gap: 8 }}>
            <Text
              style={{
                ...pdfTypography.paymentTitle,
                width: 112,
                flexShrink: 0,
              }}
            >
              Swift Code
            </Text>
            <Text
              style={{
                flex: 1,
                ...pdfTypography.itemDescription,
              }}
            >
              {swiftCode ? swiftCode : "-"}
            </Text>
          </View>
          {routingCode ? (
            <View style={{ ...pdfUtils.flexRowItemCenter, gap: 8 }}>
              <Text
                style={{
                  ...pdfTypography.paymentTitle,
                  width: 112,
                  flexShrink: 0,
                }}
              >
                Routing Code
              </Text>
              <Text
                style={{
                  flex: 1,
                  ...pdfTypography.itemDescription,
                }}
              >
                {routingCode}
              </Text>
            </View>
          ) : undefined}
          {ifscCode ? (
            <View style={{ ...pdfUtils.flexRowItemCenter, gap: 8 }}>
              <Text
                style={{
                  ...pdfTypography.paymentTitle,
                  width: 112,
                  flexShrink: 0,
                }}
              >
                IFSC Code
              </Text>
              <Text
                style={{
                  flex: 1,
                  ...pdfTypography.itemDescription,
                }}
              >
                {ifscCode}
              </Text>
            </View>
          ) : undefined}
        </View>
      </View>
      <View
        style={{
          flex: 1,
          paddingLeft: 40,
          paddingRight: 12,
          paddingTop: 10,
          paddingBottom: 6,
          flexDirection: "column",
        }}
      >
        <Text style={{ ...pdfTypography.title, paddingBottom: 12 }}>
          Payable in
        </Text>
        {currencyDetails && (
          <View style={{ ...pdfUtils.flexRowItemCenter, gap: 8 }}>
            <Image
              src={countryImageUrl}
              style={{
                width: 30,
                height: 30,
                flexShrink: 0,
                borderRadius: 15,
                objectFit: "cover",
              }}
            />
            <View>
              <Text style={{ fontSize: 14, fontWeight: "medium" }}>
                {currencyDetails.currencyName}
              </Text>
              <Text style={pdfTypography.title}>
                {currencyDetails.currencySymbol}{" "}
                {currencyDetails.currencyShortForm}
              </Text>
            </View>
          </View>
        )}
      </View>
    </View>
  );
};
