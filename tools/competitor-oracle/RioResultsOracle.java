// The RDF4J half of the SPARQL query result comparison in the competitor acceptance run.
//
// Same line protocol as the other oracles: `<id>\t<format>\t<path>\t<base>` per stdin line, one
// answer line per job `<id>\t<ok|error>\t<detail>`. `format` is one of `results-srx`,
// `results-srj`, `results-csv`, `results-tsv`; the parser itself is chosen from the file name
// through RDF4J's registry, so the Java side never decides which format a file claims to be.
//
// A result document may be a SELECT table or an ASK boolean: the tuple parser is tried first and
// the boolean parser only when the tuple parser refuses the bytes.
//
// Not part of the build: `tools/competitor-acceptance.py` compiles it with the JDK on PATH against
// RDF4J_CLASSPATH (or /tmp/rdf4j-jars), which must hold the Rio jars plus the query-result jars
// (`rdf4j-queryresultio-*`, `rdf4j-query`, `rdf4j-sail-api`, `opencsv`). When they are absent the
// oracle is recorded as unavailable rather than silently skipped.
import java.io.BufferedReader;
import java.io.FileInputStream;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.util.List;

import org.eclipse.rdf4j.query.AbstractTupleQueryResultHandler;
import org.eclipse.rdf4j.query.BindingSet;
import org.eclipse.rdf4j.query.BooleanQueryResultHandler;
import org.eclipse.rdf4j.query.TupleQueryResultHandlerException;
import org.eclipse.rdf4j.query.resultio.BooleanQueryResultParser;
import org.eclipse.rdf4j.query.resultio.QueryResultFormat;
import org.eclipse.rdf4j.query.resultio.QueryResultIO;
import org.eclipse.rdf4j.query.resultio.QueryResultParser;
import org.eclipse.rdf4j.query.resultio.TupleQueryResultParser;

public final class RioResultsOracle {
    private static final class RowCounter extends AbstractTupleQueryResultHandler {
        int rows = 0;

        @Override
        public void handleSolution(BindingSet bindingSet) {
            rows++;
        }
    }

    private static String message(Throwable error) {
        return String.valueOf(error.getMessage() == null ? error.toString() : error.getMessage());
    }

    public static void main(String[] args) throws Exception {
        PrintStream out = new PrintStream(System.out, true, "UTF-8");
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = in.readLine()) != null) {
            if (line.isEmpty()) continue;
            String[] parts = line.split("\t", -1);
            String id = parts[0];
            String path = parts[2];
            try {
                QueryResultFormat format = QueryResultIO.getParserFormatForFileName(path)
                    .orElseThrow(() -> new IllegalArgumentException("no RDF4J result format for " + path));
                String verdict;
                try {
                    TupleQueryResultParser parser = QueryResultIO.createTupleParser(format);
                    RowCounter counter = new RowCounter();
                    parser.setQueryResultHandler(counter);
                    parser.parse(new FileInputStream(path));
                    verdict = "rows " + counter.rows;
                } catch (Throwable table) {
                    try {
                        BooleanQueryResultParser parser = QueryResultIO.createBooleanParser(format);
                        final boolean[] value = {false};
                        parser.setQueryResultHandler(new BooleanQueryResultHandler() {
                            @Override
                            public void handleBoolean(boolean answer) {
                                value[0] = answer;
                            }

                            @Override
                            public void handleLinks(List<String> links) {
                            }

                            @Override
                            public void startQueryResult(List<String> bindingNames)
                                throws TupleQueryResultHandlerException {
                            }

                            @Override
                            public void endQueryResult() throws TupleQueryResultHandlerException {
                            }

                            @Override
                            public void handleSolution(BindingSet bindingSet)
                                throws TupleQueryResultHandlerException {
                            }
                        });
                        parser.parse(new FileInputStream(path));
                        verdict = "ask " + value[0];
                    } catch (Throwable bool) {
                        throw new IllegalStateException(
                            "tuple: " + message(table) + " / boolean: " + message(bool));
                    }
                }
                out.println(id + "\tok\t" + verdict);
            } catch (Throwable error) {
                String detail = message(error);
                detail = detail.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ');
                if (detail.length() > 200) detail = detail.substring(0, 200);
                out.println(id + "\terror\t" + detail);
            }
        }
    }
}
