// Use an isolated database named lsr_test on 127.0.0.1. Enable with LSR_PG_TEST=true
// and supply LSR_PG_TEST_PORT, LSR_PG_TEST_USER, and LSR_PG_TEST_PASSWORD.
require('./mysql.integration.test')('postgres');
