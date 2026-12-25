function daysAgoIso(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Realistic mixed inbox sample emails containing valid warranty invoices
 * alongside non-warranty noise (food delivery, tickets, trading notes, newsletters)
 * to demonstrate targeted filtering and warranty-only extraction.
 */
export function buildSampleInboxEmails() {
  return [
    {
      id: 'sample_macbook',
      subject: 'Tax Invoice for your Apple Order #W908124412',
      from: 'Apple Store India <noreply@apple.com>',
      date: daysAgoIso(120),
      bodyText: `
        Order ID: W908124412
        Invoice Number: INV-APL-2026-4412
        Purchase Date: ${daysAgoIso(120)}
        Product Name: MacBook Pro 14-inch M3
        Serial Number: C02ZQ19KLVDL
        Coverage: 12 months manufacturer warranty from date of purchase.
        Promotional Banner: Shop accessories with 10% instant bank discount!
        Unsubscribe from promotional updates | Terms and Conditions apply.
      `,
    },
    {
      id: 'sample_lg_fridge',
      subject: 'Order Delivered & Invoice - LG 260L Smart Inverter Refrigerator',
      from: 'Amazon.in <auto-confirm@amazon.in>',
      date: daysAgoIso(350),
      bodyText: `
        <html><body>
          <p>Order No: 408-9928172-1120394</p>
          <p>Tax Invoice No: AMZ-IN-88421</p>
          <p>Order Date: ${daysAgoIso(350)}</p>
          <p>Item: LG 260L 3 Star Frost-Free Refrigerator</p>
          <p>Model No: GL-I292RPZX</p>
          <p>Warranty Period: 1 Year comprehensive product warranty</p>
          <p>Follow us on Instagram | Download our app for flash sale alerts!</p>
        </body></html>
      `,
    },
    {
      id: 'sample_bosch_washer',
      subject: 'Your Bosch Washing Machine Invoice & Warranty Card',
      from: 'Flipkart Orders <noreply@flipkart.com>',
      date: daysAgoIso(760),
      bodyText: `
        Order # OD3301928475610
        Bill No: FK-BLR-77301
        Date of Purchase: ${daysAgoIso(760)}
        Product: Bosch 7 kg 5 Star Front Load Washing Machine
        Serial No: BSN99481029
        2 Years Manufacturer Warranty included.
        Legal Disclaimer: This is an auto-generated email.
      `,
    },
    {
      id: 'sample_zomato_noise',
      subject: 'Your Zomato order receipt #ZMT-88219',
      from: 'Zomato <noreply@zomato.com>',
      date: daysAgoIso(3),
      bodyText: `
        Restaurant Bill & Food Delivery Receipt
        Order ID: ZMT-88219
        Thank you for ordering Masala Dosa & Filter Coffee. Tip for rider: ₹20.
      `,
    },
    {
      id: 'sample_bms_noise',
      subject: 'BookMyShow Movie Ticket Confirmation #BMS-4410',
      from: 'BookMyShow <tickets@bookmyshow.com>',
      date: daysAgoIso(10),
      bodyText: `
        PVR Cinemas Movie Ticket Receipt
        Seat No: J12, J13. Showtime: 7:30 PM.
      `,
    },
    {
      id: 'sample_zerodha_noise',
      subject: 'Zerodha Daily Equity Contract Note & Statement',
      from: 'Zerodha <no-reply@zerodha.com>',
      date: daysAgoIso(5),
      bodyText: `
        NSE India Equity Contract Note for Demat Account
        Account Statement summary attached.
      `,
    },
    {
      id: 'sample_newsletter_noise',
      subject: 'Weekly Digest: Extended Warranty Tips & Flash Sale Deals',
      from: 'TechDeals Newsletter <digest@techdeals.example>',
      date: daysAgoIso(2),
      bodyText: `
        Weekly Digest - Top stories curated for you!
        Learn how warranty periods work and save on special sale ends tonight.
        View in browser | Unsubscribe
      `,
    },
  ];
}
