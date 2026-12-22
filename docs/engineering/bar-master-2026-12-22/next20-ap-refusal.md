# NEXT-20 Accounts Payable refusal handling

Local bill, payment, reversal and credit-note actions display success only
after the local authority confirms the operation. A refusal displays the
server reason and leaves the form intact for correction. An unknown result
keeps the original operation identity for retry.

The local invoice form also checks the loaded scoped bills for the same
supplier and normalized reference. It preserves the entered reference and
leading zeroes. Matching date and amount with a different reference is
advisory. An existing retry identity remains usable after a lost reply.
The server's uniqueness constraint remains authoritative across outlets
and concurrent tills.

Manual impact: Update the Accounts Payable guidance to explain the difference
between a refused operation and an unconfirmed result. Approved guide updates
remain pending.

The focused AP adapter and retry tests passed 9/9. Installed UI and database
qualification remain unverified.
