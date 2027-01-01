// P7-01/02: no remote mapping or eligible signed maintenance target in this distribution.
// Fail before opening an IPC endpoint, even when launched manually.
Console.Error.WriteLine("No enrolled Regency maintenance service.");
return 1;
