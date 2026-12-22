# Owner setup interruption recovery

Bar manual impact

- Required — first-owner setup recovery after an interrupted local profile write.
- The resume screen identifies the saved owner attempt and asks for the original PIN and password. A different PIN is refused before contacting the service. The same protected setup identity is reused. An unmatched device credential still requires authorized repair.
- Screenshots and quick-start need review against the packaged build before guide approval. No new controls or screen captures were introduced by this fix.
- The isolated runtime regression covers interruption, restart, mismatched credentials and retry of the original setup identity. Windows packaged recovery and ordinary-user guide access remain unverified.
