import { StyleSheet } from '@react-pdf/renderer';

const colors = {
    gray300: '#d1d5db',
    gray400: '#9ca3af',
    gray500: '#6b7280',
    gray600: '#4b5563',
    'gray550/900': 'rgb(115 115 115 / 0.9)'
}

export const pdfTypography = StyleSheet.create({
    title: {
        fontSize: 11,
        fontWeight: "semibold",
        textTransform: "uppercase",
        color: colors.gray400
    },
    subTitle: {
        fontSize: 12,
        fontWeight: "medium",
    },
    text2xl: {
        fontSize: 24,
        fontWeight: 'medium'
    },
    description: {
        color: colors['gray550/900'],
        fontSize: 12
    },
    itemDescription: {
        color: colors.gray600,
        fontSize: 12,
        fontWeight: "medium",
        flexWrap: 'wrap'
    },
    amount: {
        fontSize: 16,
        fontWeight: "medium",
        flexWrap: 'wrap'
    },
    paymentTitle: {
        fontSize: 12,
        fontWeight: "medium",
        flexWrap: 'wrap',
        color: colors.gray500
    }

})

export const pdfUtils = StyleSheet.create({
    flexRowBetween: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexDirection: 'row',
    },
    borderTop: { borderTop: `1px solid ${colors.gray300}`, borderTopStyle: 'dashed', },
    borderBottom: { borderBottom: `1px solid ${colors.gray300}`, borderBottomStyle: 'dashed', },
    borderLeft: { borderLeft: `1px solid ${colors.gray300}`, borderLeftStyle: 'dashed', },
    borderRight: { borderRight: `1px solid ${colors.gray300}`, borderRightStyle: 'dashed', },
    emphasizedBorderRight: { borderRight: '1px solid #314159', borderRightStyle: 'dashed', },
    emphasizedBorderTop: { borderTop: '1px solid #314159', borderTopStyle: 'dashed', },
    emphasizedBorderBottom: { borderBottom: '1px solid #314159', borderBottomStyle: 'dashed', },
    flexRowItemCenter: {
        display: 'flex',
        alignItems: 'center',
        flexDirection: 'row',
    },
    flexRowItemSpaceAround: {
        display: 'flex',
        alignItems: 'center',
        flexDirection: 'row',
        justifyContent: 'space-around'
    },
    flexColBetween: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexDirection: 'column',
    },
})

export const pdfContainers = StyleSheet.create({
    page: {
        fontFamily: "Geist",
        display: "flex",
        flexDirection: "column",
    },
    invoiceTerms: {
        paddingHorizontal: 40,
        paddingVertical: 16,
        display: 'flex',
        alignItems: "center",
        flexDirection: 'row',
    },
    CompanyDetails: {
        paddingHorizontal: 40,
        paddingVertical: 10,
    },
    AccountDetails: {
        paddingHorizontal: 40,
        paddingVertical: 10,
    }
})


