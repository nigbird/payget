import { NextResponse } from 'next/server';
import { db, sanitizeTransaction } from '@/lib/db';
import { requireAuthUser, canAccessMerchant } from '@/lib/request-auth';
import { transactionVisibility } from '@/lib/sales-visibility';

/**
 * Without from/to: the merchant's most recent transactions (capped, polled by the portal).
 * With from and/or to (ISO instants): one batch of that range; when more remain, the
 * X-Next-Cursor response header holds the value to pass back as `cursor`.
 * X-Server-Time lets the page work out today's date without trusting the device clock.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const user = await requireAuthUser(request);

  if (!user?.id || !user.role) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!canAccessMerchant(user, id)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const fromParam = searchParams.get('from');
  const toParam = searchParams.get('to');
  const from = fromParam ? new Date(fromParam) : undefined;
  const to = toParam ? new Date(toParam) : undefined;
  if ((from && isNaN(from.getTime())) || (to && isNaN(to.getTime()))) {
    return NextResponse.json({ error: 'Invalid date range' }, { status: 400 });
  }

  const { transactions, nextCursor } =
    from || to
      ? await db.getMerchantTransactionsInRange(id, { from, to, cursor: searchParams.get('cursor') || undefined })
      : { transactions: await db.getTransactionsByMerchant(id), nextCursor: null };

  const isVisible = await transactionVisibility(user as Parameters<typeof transactionVisibility>[0], id);

  return NextResponse.json(
    transactions.filter(isVisible).map(sanitizeTransaction),
    {
      headers: {
        'X-Server-Time': new Date().toISOString(),
        ...(nextCursor ? { 'X-Next-Cursor': nextCursor } : {}),
      },
    }
  );
}
