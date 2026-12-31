// The OWL API half of the export and input acceptance runs.
//
// Two commands, one JVM each (the oracle runs a handful of documents, so the JVM start cost is
// irrelevant here, unlike the W3C suite batch in tools/competitor-oracle/JenaOracle.java):
//
//   read <format> <path>
//       Load one OWL 2 document in the named structural syntax (`functional`, `xml` or
//       `manchester`) and print one line of JSON with the signature and axiom counts the
//       reference implementation sees. A document the reference parser refuses exits non-zero
//       with the parser's diagnostics on stderr, which is the verdict the caller reads.
//
//   write <source-format> <source-path> <target-format> <out-path>
//       Load a document, save the same ontology in the target syntax and print `written`. Used to
//       produce OWL/XML bytes from the reference writer for the `owl-xml` input adapter, so the
//       adapter is asked about another implementation's bytes instead of its own fixture.
//
// Not part of the build: `tools/export-oracle.py` compiles it with the JDK on PATH against the
// OWL API library directory named by `OWLAPI_LIBS` (default /tmp/owlapi-libs). The OWL API 5.5.0
// distribution jar does not embed its dependencies, so that directory carries the jars the
// parser loads (RDF4J 4.2.0 Rio jars for the functional parser, caffeine, guava, hppcrt, xz,
// jsonld-java and slf4j) as the tool's docstring lists.

import java.io.File;
import java.io.FileOutputStream;
import org.semanticweb.owlapi.apibinding.OWLManager;
import org.semanticweb.owlapi.io.FileDocumentSource;
import org.semanticweb.owlapi.model.AxiomType;
import org.semanticweb.owlapi.model.OWLAnnotationAssertionAxiom;
import org.semanticweb.owlapi.model.OWLAnnotationProperty;
import org.semanticweb.owlapi.model.OWLClass;
import org.semanticweb.owlapi.model.OWLDataProperty;
import org.semanticweb.owlapi.model.OWLDocumentFormat;
import org.semanticweb.owlapi.model.OWLNamedIndividual;
import org.semanticweb.owlapi.model.OWLObjectProperty;
import org.semanticweb.owlapi.model.OWLOntology;
import org.semanticweb.owlapi.model.OWLOntologyID;
import org.semanticweb.owlapi.model.OWLOntologyManager;
import org.semanticweb.owlapi.model.parameters.Imports;

public final class OWLOracle {
    private static OWLDocumentFormat formatOf(String name) {
        switch (name) {
            case "xml":
                return new org.semanticweb.owlapi.formats.OWLXMLDocumentFormat();
            case "manchester":
                return new org.semanticweb.owlapi.formats.ManchesterSyntaxDocumentFormat();
            case "functional":
                return new org.semanticweb.owlapi.formats.FunctionalSyntaxDocumentFormat();
            default:
                throw new IllegalArgumentException("unknown OWL format " + name);
        }
    }

    private static OWLOntology load(OWLOntologyManager manager, String format, String path)
            throws Exception {
        // The format is named rather than guessed from the extension: `.owl` is shared by RDF/XML,
        // Functional Syntax and OWL/XML, and a fixture named for the syntax under test must be
        // parsed as that syntax.
        return manager.loadOntologyFromOntologyDocument(
                new FileDocumentSource(new File(path), formatOf(format)));
    }

    private static void read(String format, String path) throws Exception {
        OWLOntologyManager manager = OWLManager.createOWLOntologyManager();
        OWLOntology ontology = load(manager, format, path);
        OWLOntologyID id = ontology.getOntologyID();
        int annotationAssertions = 0;
        for (OWLAnnotationAssertionAxiom axiom
                : ontology.getAxioms(AxiomType.ANNOTATION_ASSERTION, Imports.INCLUDED)) {
            // Annotations of the ontology IRI itself are ontology annotations, not
            // AnnotationAssertions over signatures this reading counts.
            if (axiom.getSubject() instanceof OWLNamedIndividual) continue;
            annotationAssertions++;
        }
        System.out.println(
                "{\"ontology\":"
                        + (id.getOntologyIRI().isPresent()
                                ? "\"" + id.getOntologyIRI().get() + "\""
                                : "null")
                        + ",\"classes\":"
                        + ontology.getClassesInSignature(Imports.INCLUDED).size()
                        + ",\"objectProperties\":"
                        + ontology.getObjectPropertiesInSignature(Imports.INCLUDED).size()
                        + ",\"dataProperties\":"
                        + ontology.getDataPropertiesInSignature(Imports.INCLUDED).size()
                        + ",\"annotationProperties\":"
                        + ontology.getAnnotationPropertiesInSignature(Imports.INCLUDED).size()
                        + ",\"individuals\":"
                        + ontology.getIndividualsInSignature(Imports.INCLUDED).size()
                        + ",\"subclassAxioms\":"
                        + ontology.getAxioms(AxiomType.SUBCLASS_OF, Imports.INCLUDED).size()
                        + ",\"disjointAxioms\":"
                        + ontology.getAxioms(AxiomType.DISJOINT_CLASSES, Imports.INCLUDED).size()
                        + ",\"annotationAssertions\":"
                        + annotationAssertions
                        + ",\"functionalObject\":"
                        + ontology.getAxioms(AxiomType.FUNCTIONAL_OBJECT_PROPERTY, Imports.INCLUDED)
                                .size()
                        + ",\"functionalData\":"
                        + ontology.getAxioms(AxiomType.FUNCTIONAL_DATA_PROPERTY, Imports.INCLUDED)
                                .size()
                        + ",\"objectDomain\":"
                        + ontology.getAxioms(AxiomType.OBJECT_PROPERTY_DOMAIN, Imports.INCLUDED)
                                .size()
                        + ",\"objectRange\":"
                        + ontology.getAxioms(AxiomType.OBJECT_PROPERTY_RANGE, Imports.INCLUDED)
                                .size()
                        + ",\"dataDomain\":"
                        + ontology.getAxioms(AxiomType.DATA_PROPERTY_DOMAIN, Imports.INCLUDED)
                                .size()
                        + ",\"dataRange\":"
                        + ontology.getAxioms(AxiomType.DATA_PROPERTY_RANGE, Imports.INCLUDED)
                                .size()
                        + ",\"classAssertions\":"
                        + ontology.getAxioms(AxiomType.CLASS_ASSERTION, Imports.INCLUDED).size()
                        + ",\"axiomCount\":"
                        + ontology.getAxiomCount(Imports.INCLUDED)
                        + "}");
    }

    private static void write(String sourceFormat, String sourcePath, String targetFormat,
            String outPath) throws Exception {
        OWLOntologyManager manager = OWLManager.createOWLOntologyManager();
        OWLOntology ontology = load(manager, sourceFormat, sourcePath);
        manager.setOntologyFormat(ontology, formatOf(targetFormat));
        try (FileOutputStream stream = new FileOutputStream(outPath)) {
            manager.saveOntology(ontology, stream);
        }
        System.out.println("written");
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 3 && args[0].equals("read")) {
            read(args[1], args[2]);
            return;
        }
        if (args.length == 5 && args[0].equals("write")) {
            write(args[1], args[2], args[3], args[4]);
            return;
        }
        System.err.println(
                "usage: OWLOracle read <format> <path>"
                        + " | write <source-format> <path> <target-format> <out>");
        System.exit(2);
    }
}
